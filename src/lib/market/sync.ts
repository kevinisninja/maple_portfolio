import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { RollSummary } from "@/db/schema";
import { SERVERS, type Server } from "@/lib/servers";
import { todayUtc } from "@/lib/dates";
import { crateGameIds, getCrateIndices, getTopIndex } from "@/lib/crates";
import { refreshSnapshots } from "@/lib/portfolio";
import { BudgetExhausted, MesosWatch, type PricesItem, type Sale } from "./client";
import { priceStatsFor, projectStats } from "./price-stats";

/**
 * The market job (every 15 minutes from cron-job.org; .github/workflows/market-sync.yml
 * runs it by hand). Each run spends at most RUN_MAX_CALLS mesos.watch calls over up to
 * RUN_DEADLINE_MS, paced under the API's 60-a-minute limit, in this order:
 *
 * 1. Sweep: every active item's lowest listing, listing count and 7-day median, 60
 *    items a call, into market_state (latest) and market_reading (hourly history).
 *    Every item is swept hourly while history backfill is still running, then every
 *    30 minutes. The site's price is the lowest listing (unless it's a joke listing,
 *    see writeReadings); price history (item_price) is each day's median of it.
 *    Item pages also refresh one item on demand once it's 15 minutes old
 *    (refreshIfStale).
 * 2. Paused items are rechecked daily and become active once they trade. An active item
 *    that has never traded (nothing listed or sold this week in either world, and no
 *    sales history) is paused by the sweep, e.g. a newly patched-in item not yet traded.
 * 3. Sales reads: every traded item at least daily (equipment every 6 hours once
 *    backfill is done). A read pages back until it reaches the previous read's newest
 *    sale, so the sales history (sale_day, sale_roll_day) has no gaps.
 * 4. History backfill: older sales pages, back to the Classic World launch, for every
 *    item: held and crate items first, then equipment and NX, then the rest. Gets
 *    BACKFILL_SHARE calls of each run, and everything reads leave.
 *
 * Reads and backfill only go out while the account's calls left today cover the rest
 * of today's sweeps, on-demand refreshes and DAILY_RESERVE.
 */
export const RUN_MAX_CALLS = 180;
/** A run stops starting calls after this long (the route's maxDuration is 300s). */
const RUN_DEADLINE_MS = 230_000;
/** At most 48 calls a minute, leaving room under the 60-a-minute limit for on-demand refreshes. */
const MIN_GAP_MS = 1_250;
/** Calls left alone each day for the account owner's own use. */
export const DAILY_RESERVE = 500;
/** Calls kept per remaining hour of the day for on-demand refreshes from item pages. */
const ON_DEMAND_PER_HOUR = 40;
/** Sweep age before an item is swept again: hourly during history backfill, then every 30 minutes. */
const SWEEP_EVERY_MIN_BACKFILL = 55;
const SWEEP_EVERY_MIN = 25;
/** Item pages refresh their item when its sweep reading is older than this. */
export const ON_DEMAND_STALE_MIN = 15;
const PAUSED_RECHECK_HOURS = 24;
export const READING_RETENTION_DAYS = 7;
/** Sales reads: every traded item daily; equipment every 6 hours once history backfill is done. */
const READ_INTERVAL_H = 24;
const EQUIP_READ_INTERVAL_H = 6;
const MAX_INTERVAL_H = 96;
/** A read pages back at most this far to reach the previous read (9,000 sales). */
const MAX_READ_PAGES = 60;
/** The Classic World launch: no sales before this. */
const LAUNCH_S = Date.parse("2026-10-06T00:00:00Z") / 1000;
/** Sales windows asked of the API. Backfill cursors only work with the same `days`. */
const SALES_DAYS = 90;
/** Recent price: sales from the last day, or failing that the newest few. */
const RECENT_WINDOW_S = 24 * 3600;
const RECENT_MIN_SALES = 5;
const RECENT_FALLBACK_SALES = 20;
/** A lowest listing more than this many times the recent sales median is ignored. */
const OUTLIER_FACTOR = 3;
/** item_price.source values the job writes. */
const SOURCE_LISTING = "mesos.watch:listing";
const SOURCE_SALES = "mesos.watch:sales";
/** Sales at or above this (per piece) are kept individually in big_sale. */
export const BIG_SALE_MIN = 1_000_000;
/** Items with a big sale this week are read at least this often, so big sales surface within a day. */
const BIG_TICKET_INTERVAL_H = 24;
/** Calls per run kept for history backfill while it has work (see runMarketSync). */
const BACKFILL_SHARE = 60;

export type SyncResult = {
  calls: number;
  dailyRemaining: number | null;
  dailyLimit?: number | null;
  swept: number;
  activated: number;
  /** Active items paused because they've never traded (see pauseNeverTraded). */
  paused?: number;
  salesRead: number;
  /** Pages those reads took (a read pages back to the previous one). */
  readPages?: number;
  backfillPages: number;
  skipped?: string;
  /** Why the run ended early: its call budget ran out, or mesos.watch's per-minute limit (429). */
  stopped?: string;
  errors: string[];
};

type Grade = "all" | "clean" | "scrolled";

export async function runMarketSync({ maxCalls = RUN_MAX_CALLS } = {}): Promise<SyncResult> {
  const result: SyncResult = { calls: 0, dailyRemaining: null, swept: 0, activated: 0, paused: 0, salesRead: 0, readPages: 0, backfillPages: 0, errors: [] };
  if (!(await takeLease())) return { ...result, skipped: "Another run is in progress" };
  const mw = new MesosWatch(maxCalls, { minGapMs: MIN_GAP_MS, deadline: Date.now() + RUN_DEADLINE_MS, waitOn429: 60 });
  try {
    await ensureStateRows();
    const priced = new Set<Server>();
    try {
      const historyDone = !(await historyPending());
      const sweepMin = historyDone ? SWEEP_EVERY_MIN : SWEEP_EVERY_MIN_BACKFILL;
      // Each step adds to `result` as it goes, so a run cut short still reports what it did.
      for (const server of SERVERS) await sweep(mw, server, sweepMin, result, priced);
      // Each later call only goes out while today's calls left cover what's still needed
      // after it (checked per call: until the first answer, the count isn't known).
      const plan = await budgetPlan(sweepMin);
      const affords = (need: number) => () => mw.dailyRemaining == null || mw.dailyRemaining > need;
      // Sweeps (the site's prices) come first; reads and history backfill share the
      // rest, with BACKFILL_SHARE of each run kept for backfill while it has work.
      const affordable = affords(DAILY_RESERVE + plan.sweepsLeftToday + plan.onDemandLeftToday);
      const keep = (await backfillPending()) && affordable() ? Math.min(BACKFILL_SHARE, mw.left) : 0;
      await readDueSales(mw, affordable, keep, historyDone, result, priced);
      await backfill(mw, affordable, result);
    } catch (err) {
      if (!(err instanceof BudgetExhausted)) throw err;
      result.stopped = err.message;
    }
    if (priced.size) await afterPricing([...priced]);
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    console.error("[market] run failed", err);
  } finally {
    result.calls = mw.calls;
    result.dailyRemaining = mw.dailyRemaining;
    result.dailyLimit = mw.dailyLimit;
    await releaseLease(result);
  }
  return result;
}

/* ───────────── Lease (runs can overlap: Hobby schedules have 15 min jitter) ───────────── */

async function takeLease(): Promise<boolean> {
  const res = await db.execute(sql`
    INSERT INTO sync_state (key, value, updated_at) VALUES ('market:lease', to_jsonb(now() + interval '6 minutes'), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      WHERE (sync_state.value #>> '{}')::timestamptz < now()
    RETURNING key
  `);
  return res.rows.length > 0;
}

/** Recent runs kept in sync_state "market:runs" (newest first): a day of 15-minute runs, for the admin status card. */
export const RUNS_KEPT = 96;

async function releaseLease(result: SyncResult) {
  const run = JSON.stringify({ ...result, at: new Date().toISOString() });
  await db.execute(sql`
    INSERT INTO sync_state (key, value, updated_at) VALUES
      ('market:lease', to_jsonb(now()), now()),
      ('market:last-run', ${run}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `);
  await db.execute(sql`
    INSERT INTO sync_state (key, value, updated_at) VALUES ('market:runs', jsonb_build_array(${run}::jsonb), now())
    ON CONFLICT (key) DO UPDATE SET updated_at = now(), value = (
      SELECT coalesce(jsonb_agg(r ORDER BY n), '[]'::jsonb) FROM (
        SELECT r, n FROM jsonb_array_elements(jsonb_build_array(${run}::jsonb) || coalesce(sync_state.value, '[]'::jsonb))
          WITH ORDINALITY AS t(r, n)
        ORDER BY n LIMIT ${RUNS_KEPT}
      ) kept)
  `);
}

/** Every catalog item that may be fetched gets a state row per world. */
async function ensureStateRows() {
  await db.execute(sql`
    INSERT INTO market_state (item_id, server)
    SELECT i.id, s.server FROM item i CROSS JOIN unnest(enum_range(NULL::server)) AS s(server)
    WHERE i.game_id IS NOT NULL AND NOT i.hidden AND i.feed_status <> 'untradeable'
    ON CONFLICT DO NOTHING
  `);
}

/** Sweep and on-demand calls still needed today, so reads and backfill never starve the site's prices. */
async function budgetPlan(sweepMin: number) {
  const res = await db.execute<{ active: number; hours: number }>(sql`
    SELECT
      (SELECT count(*) FROM item WHERE feed_status = 'active' AND game_id IS NOT NULL AND NOT hidden)::int AS active,
      extract(epoch FROM date_trunc('day', now()) + interval '1 day' - now())::float8 / 3600 AS hours
  `);
  const { active, hours } = res.rows[0];
  const passesPerHour = Math.ceil(60 / (sweepMin + 5));
  const sweepsPerHour = Math.ceil(Number(active) / 60) * SERVERS.length * passesPerHour;
  return {
    sweepsLeftToday: Math.ceil(Number(hours) * sweepsPerHour),
    onDemandLeftToday: Math.ceil(Number(hours) * ON_DEMAND_PER_HOUR),
  };
}

/** History isn't complete while some traded item's backfill hasn't finished (or started). */
async function historyPending(): Promise<boolean> {
  const res = await db.execute(sql`
    SELECT 1 FROM market_state m JOIN item i ON i.id = m.item_id
    WHERE i.feed_status = 'active' AND NOT i.hidden AND i.game_id IS NOT NULL AND NOT m.backfill_done
      AND (m.backfill_before IS NOT NULL OR (m.backfill_pages = 0 AND coalesce(m.sales_7d, 0) > 0))
    LIMIT 1
  `);
  return res.rows.length > 0;
}

/* ───────────── 1–2. Hourly sweep and paused recheck ───────────── */

async function sweep(mw: MesosWatch, server: Server, sweepMin: number, result: SyncResult, priced: Set<Server>) {
  const errors = result.errors;
  let swept = 0;
  while (mw.left > 0) {
    const due = await db.execute<{ item_id: number; game_id: number; feed_status: string }>(sql`
      SELECT m.item_id, i.game_id, i.feed_status FROM market_state m JOIN item i ON i.id = m.item_id
      WHERE m.server = ${server} AND NOT i.hidden AND i.game_id IS NOT NULL AND (
        (i.feed_status = 'active' AND (m.reading_at IS NULL OR m.reading_at < now() - ${`${sweepMin} minutes`}::interval))
        OR (i.feed_status = 'paused' AND (m.reading_at IS NULL OR m.reading_at < now() - ${`${PAUSED_RECHECK_HOURS} hours`}::interval)))
      ORDER BY m.reading_at NULLS FIRST, m.item_id
      LIMIT 60
    `);
    if (!due.rows.length) break;
    const byGameId = new Map(due.rows.map((r) => [Number(r.game_id), r]));
    const answer = await pricesIsolatingFailures(mw, server, [...byGameId.keys()], errors);
    const rows = readingRows(answer, byGameId);
    // Items the API didn't answer for (or errored on) still count as read, so the sweep
    // moves on; they're tried again next hour.
    const answered = new Set(rows.map((r) => r.item_id));
    const unanswered = due.rows.filter((r) => !answered.has(Number(r.item_id))).map((r) => Number(r.item_id));
    await writeReadings(server, rows, unanswered);
    const wake = rows.filter((r) => r.status === "paused" && (r.sales7d > 0 || r.listings > 0)).map((r) => r.item_id);
    if (wake.length) {
      await db.execute(sql`UPDATE item SET feed_status = 'active' WHERE id = ANY(${intArray(wake)})`);
      result.activated += wake.length;
    }
    result.paused = (result.paused ?? 0) + (await pauseNeverTraded(rows));
    swept += rows.length;
    result.swept += rows.length;
    if (rows.length) priced.add(server);
  }
  if (swept) {
    await db.execute(sql`DELETE FROM market_reading WHERE at < now() - ${`${READING_RETENTION_DAYS} days`}::interval`);
    await db.execute(sql`DELETE FROM big_sale WHERE sold_at < now() - interval '30 days'`);
  }
}

/**
 * Pause swept active items that have never traded: nothing listed and no sales this
 * week in either world (an unswept world doesn't count as quiet), and no sales history
 * at all. Items that traded before stay active, so a slow market keeps its prices.
 * Paused items are rechecked daily and wake once anything is listed or sold.
 */
async function pauseNeverTraded(rows: ReadingRow[]): Promise<number> {
  const quiet = rows.filter((r) => r.status === "active" && r.sales7d === 0 && r.listings === 0).map((r) => r.item_id);
  if (!quiet.length) return 0;
  const res = await db.execute(sql`
    UPDATE item i SET feed_status = 'paused'
    WHERE i.id = ANY(${intArray(quiet)}) AND i.feed_status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM market_state m WHERE m.item_id = i.id
          AND (m.reading_at IS NULL OR coalesce(m.listings, 0) > 0 OR coalesce(m.sales_7d, 0) > 0))
      AND NOT EXISTS (SELECT 1 FROM sale_day s WHERE s.item_id = i.id)
    RETURNING i.id
  `);
  return res.rows.length;
}

/**
 * The bulk prices call, but a failing batch (mesos.watch answers 500 for some item
 * IDs) is split in halves until the bad IDs are isolated, so one bad item can't stall
 * the sweep. Budget exhaustion still ends the run.
 */
async function pricesIsolatingFailures(mw: MesosWatch, server: Server, ids: number[], errors: string[]): Promise<PricesItem[]> {
  try {
    return await mw.prices(server, ids);
  } catch (err) {
    if (err instanceof BudgetExhausted) throw err;
    if (ids.length === 1) {
      errors.push(`prices ${server} ${ids[0]}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
    const mid = Math.ceil(ids.length / 2);
    const left = await pricesIsolatingFailures(mw, server, ids.slice(0, mid), errors);
    const right = mw.left > 0 ? await pricesIsolatingFailures(mw, server, ids.slice(mid), errors) : [];
    return [...left, ...right];
  }
}

type ReadingRow = { item_id: number; status: string; lowest: number | null; median7d: number | null; sales7d: number; listings: number };

function readingRows(answer: PricesItem[], byGameId: Map<number, { item_id: number; feed_status: string }>): ReadingRow[] {
  return answer.flatMap((a) => {
    const r = byGameId.get(a.item_id);
    if (!r) return [];
    const lowest = a.cheapest_unit == null ? null : Math.round(a.cheapest_unit);
    const median7d = a.typical == null ? null : Math.round(a.typical);
    return [{ item_id: Number(r.item_id), status: r.feed_status, lowest, median7d, sales7d: a.sales ?? 0, listings: a.listings ?? 0 }];
  });
}

async function writeReadings(server: Server, rows: ReadingRow[], unanswered: number[]) {
  const today = todayUtc();
  const json = JSON.stringify(rows);
  const x = sql`jsonb_to_recordset(${json}::jsonb) AS x(item_id int, status text, lowest bigint, median7d bigint, sales7d int, listings int)`;
  // The site's price: the lowest listing. A listing more than OUTLIER_FACTOR above the
  // recent sales median (clean copies for equipment; else the 7-day median) is a joke or
  // a thin market, so that median stands in; a cheap listing is a real offer and stands.
  // With nothing listed, the median.
  const ref = sql`coalesce(m.recent_price, x.median7d)`;
  await db.execute(sql`
    UPDATE market_state m SET reading_at = now(), lowest = x.lowest, median_7d = x.median7d, sales_7d = x.sales7d,
      listings = x.listings,
      current_price = CASE
        WHEN x.lowest IS NULL THEN ${ref}
        WHEN ${ref} IS NOT NULL AND x.lowest > ${ref} * ${OUTLIER_FACTOR} THEN ${ref}
        ELSE x.lowest END
    FROM ${x} WHERE m.item_id = x.item_id AND m.server = ${server}
  `);
  if (unanswered.length) {
    await db.execute(sql`UPDATE market_state SET reading_at = now() WHERE server = ${server} AND item_id = ANY(${intArray(unanswered)})`);
  }
  await db.execute(sql`
    INSERT INTO market_reading (item_id, server, at, lowest, median_7d, sales_7d, listings, price)
    SELECT x.item_id, ${server}::server, date_trunc('hour', now()), x.lowest, x.median7d, x.sales7d, x.listings, m.current_price
    FROM ${x} JOIN market_state m ON m.item_id = x.item_id AND m.server = ${server}
    WHERE x.status = 'active'
    ON CONFLICT (item_id, server, at) DO UPDATE SET lowest = EXCLUDED.lowest, median_7d = EXCLUDED.median_7d,
      sales_7d = EXCLUDED.sales_7d, listings = EXCLUDED.listings, price = EXCLUDED.price
  `);
  // Price history (item_price, one row a day): the median of the day's readings of the
  // site's price, so one odd hour doesn't set the day; volume = listings at the latest.
  // Days before this source started keep their sales-median history.
  const ids = rows.filter((r) => r.status === "active").map((r) => r.item_id);
  if (!ids.length) return;
  await db.execute(sql`
    INSERT INTO item_price (item_id, server, day, price, source, volume)
    SELECT r.item_id, ${server}::server, ${today}::date,
      round(percentile_cont(0.5) WITHIN GROUP (ORDER BY r.price))::bigint, ${SOURCE_LISTING},
      (array_agg(r.listings ORDER BY r.at DESC))[1]
    FROM market_reading r
    WHERE r.server = ${server} AND r.item_id = ANY(${intArray(ids)}) AND r.price IS NOT NULL
      AND r.at >= (${today}::date)::timestamp AT TIME ZONE 'UTC'
    GROUP BY r.item_id
    ON CONFLICT (item_id, server, day) DO UPDATE SET price = EXCLUDED.price, source = EXCLUDED.source,
      volume = EXCLUDED.volume, updated_at = now()
      WHERE item_price.source <> 'manual'
  `);
}

/**
 * Item pages: re-sweep one item (one call) when its reading is over ON_DEMAND_STALE_MIN
 * old, so a viewed item is at most that stale. Claims the item first so concurrent
 * viewers don't each spend a call; skipped when today's calls are nearly gone. Returns
 * whether it refreshed.
 */
export async function refreshIfStale(itemId: number, server: Server): Promise<boolean> {
  if (process.env.PRICE_PROVIDER !== "mesos.watch" || !process.env.MESOS_WATCH_API_KEY) return false;
  const claim = await db.execute<{ game_id: number; feed_status: string; prev: string | null }>(sql`
    UPDATE market_state m SET reading_at = now()
    FROM item i, (SELECT reading_at AS prev FROM market_state WHERE item_id = ${itemId} AND server = ${server}) o
    WHERE m.item_id = ${itemId} AND m.server = ${server} AND i.id = m.item_id
      AND i.game_id IS NOT NULL AND NOT i.hidden AND i.feed_status = 'active'
      AND (m.reading_at IS NULL OR m.reading_at < now() - ${`${ON_DEMAND_STALE_MIN} minutes`}::interval)
      AND coalesce((SELECT (value ->> 'dailyRemaining')::int FROM sync_state WHERE key = 'market:last-run'), ${DAILY_RESERVE * 3})
        > ${DAILY_RESERVE * 2}
    RETURNING i.game_id, i.feed_status, o.prev::text AS prev
  `);
  const row = claim.rows[0];
  if (!row) return false;
  try {
    const mw = new MesosWatch(1, { timeoutMs: 4_000 });
    const answer = await mw.prices(server, [Number(row.game_id)]);
    const rows = readingRows(answer, new Map([[Number(row.game_id), { item_id: itemId, feed_status: row.feed_status }]]));
    await writeReadings(server, rows, rows.length ? [] : [itemId]);
    return rows.length > 0;
  } catch (err) {
    // Put the old time back so the next view (or the sweep) tries again.
    await db.execute(sql`
      UPDATE market_state SET reading_at = ${row.prev}::timestamptz WHERE item_id = ${itemId} AND server = ${server}
    `);
    console.warn(`[market] on-demand refresh of ${itemId} on ${server} failed`, err);
    return false;
  }
}

/* ───────────── 3. Sales reads ───────────── */

type SalesTarget = { item_id: number; server: Server; game_id: number; tuc: number; backfill_pages: number; category?: string | null };
type ReadTarget = SalesTarget & { newest_s: number | null; sales_7d: number | null };

async function readDueSales(
  mw: MesosWatch,
  affordable: () => boolean,
  keep: number,
  historyDone: boolean,
  result: SyncResult,
  priced: Set<Server>,
) {
  const errors = result.errors;
  // Already read once and no sales this week on this world (per the sweep): nothing
  // new to read, so don't spend a call; look again after the longest interval.
  await db.execute(sql`
    UPDATE market_state SET next_due_at = now() + ${`${MAX_INTERVAL_H} hours`}::interval
    WHERE next_due_at <= now() AND backfill_pages > 0 AND reading_at IS NOT NULL AND coalesce(sales_7d, 0) = 0
  `);
  const crates = crateGameIds();
  const due = await db.execute<ReadTarget>(sql`
    SELECT m.item_id, m.server, i.game_id, coalesce((i.stats ->> 'tuc')::int, 0) AS tuc, m.backfill_pages, i.category,
      extract(epoch FROM m.newest_sale_at)::float8 AS newest_s, m.sales_7d
    FROM market_state m JOIN item i ON i.id = m.item_id
    WHERE i.feed_status = 'active' AND NOT i.hidden AND i.game_id IS NOT NULL AND m.next_due_at <= now()
    ORDER BY (EXISTS (SELECT 1 FROM holding h WHERE h.item_id = m.item_id)) DESC,
      (i.game_id = ANY(${crates.length ? intArray(crates) : sql`ARRAY[]::int[]`})) DESC,
      (coalesce((i.stats ->> 'tuc')::int, 0) > 0) DESC,
      coalesce(m.sales_7d, 0) DESC, m.next_due_at, m.item_id
    LIMIT ${Math.max(0, mw.left - keep)}
  `);
  for (const t of due.rows) {
    if (mw.left <= keep || !affordable()) break;
    const prev = t.newest_s == null ? null : Number(t.newest_s);
    // Pages needed to reach the previous read, from the item's weekly pace. A read that
    // doesn't fit in what this run has left waits for the next, rather than leaving a gap.
    const perHour = Number(t.sales_7d ?? 0) / 168;
    const need = prev == null ? 1 : Math.min(MAX_READ_PAGES, Math.ceil((perHour * (Date.now() / 1000 - prev)) / 3600 / 150) + 1);
    if (mw.left - keep < need) continue;
    try {
      const first = await mw.sales(t.server, Number(t.game_id), { days: SALES_DAYS });
      // Only sales newer than the previous read's newest: batches never overlap, so day
      // totals add up. An item's first tracked read takes its page as is.
      const fresh = prev == null ? [...first.sales] : first.sales.filter((x) => x.sold_at > prev);
      let cursor = first.next_before;
      let oldest = first.sales.length ? first.sales[first.sales.length - 1].sold_at : null;
      let pages = 1;
      while (prev != null && cursor && oldest != null && oldest > prev && pages < MAX_READ_PAGES && mw.left > 0 && affordable()) {
        const page = await mw.sales(t.server, Number(t.game_id), { days: SALES_DAYS, before: String(cursor) });
        pages++;
        fresh.push(...page.sales.filter((x) => x.sold_at > prev));
        cursor = page.next_before;
        oldest = page.sales.length ? page.sales[page.sales.length - 1].sold_at : null;
      }
      await ingestSales(t, fresh, { recent: first.sales, merge: prev == null ? "max" : "add" });
      const n = first.sales.length;
      const bigTicket = first.sales.some((x) => x.unit_price >= BIG_SALE_MIN && x.sold_at >= Date.now() / 1000 - 7 * 86400);
      const base = Number(t.tuc) > 0 && historyDone ? EQUIP_READ_INTERVAL_H : READ_INTERVAL_H;
      const intervalH = Math.min(base, bigTicket ? BIG_TICKET_INTERVAL_H : MAX_INTERVAL_H);
      const newest = n ? first.sales[0].sold_at : null;
      const firstOldest = n ? first.sales[n - 1].sold_at : null;
      // The first read also starts the history backfill from where its page ends.
      const startBackfill = Number(t.backfill_pages) === 0;
      const done = !first.next_before || (firstOldest != null && firstOldest < LAUNCH_S);
      await db.execute(sql`
        UPDATE market_state SET last_sync_at = now(), next_due_at = now() + ${`${Math.round(intervalH * 60)} minutes`}::interval,
          last_error = NULL,
          newest_sale_at = greatest(newest_sale_at, ${newest == null ? null : new Date(newest * 1000).toISOString()}::timestamptz)
          ${startBackfill ? sql`, backfill_before = ${first.next_before == null ? null : String(first.next_before)}, backfill_pages = 1,
            backfill_oldest_at = ${firstOldest == null ? null : new Date(firstOldest * 1000).toISOString()}::timestamptz, backfill_done = ${done}` : sql``}
        WHERE item_id = ${t.item_id} AND server = ${t.server}
      `);
      result.salesRead++;
      result.readPages = (result.readPages ?? 0) + pages;
      priced.add(t.server);
    } catch (err) {
      if (err instanceof BudgetExhausted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${t.server} ${t.game_id}: ${msg}`);
      // Try again in an hour.
      await db.execute(sql`
        UPDATE market_state SET next_due_at = now() + interval '1 hour', last_error = ${msg.slice(0, 500)}
        WHERE item_id = ${t.item_id} AND server = ${t.server}
      `);
    }
  }
}

function median(sorted: number[]) {
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : Math.round((sorted[m - 1] + sorted[m]) / 2);
}

/** Equipment with upgrade slots is split into clean (no slots used) and scrolled copies. */
function gradeOf(sale: Sale, tuc: number): Grade {
  if (tuc <= 0) return "all";
  const slots = sale.stats?.slots;
  return slots == null || slots >= tuc ? "clean" : "scrolled";
}

const dayOf = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

/**
 * How a batch of sales combines with the day rows already stored. "add": the batch
 * doesn't overlap anything stored (a read past the previous one, or a backfill page),
 * so counts add up and the median becomes the sales-weighted mean of the two (exact
 * when a day fits in one batch, close otherwise). "max": it may overlap (an item's
 * first tracked read), so a day keeps whichever saw more of it.
 */
type Merge = "add" | "max";

function dayMerge(table: "sale_day" | "sale_roll_day", merge: Merge) {
  const t = sql.raw(table);
  return merge === "add"
    ? sql`sales = ${t}.sales + EXCLUDED.sales,
        median = round((${t}.median::numeric * ${t}.sales + EXCLUDED.median::numeric * EXCLUDED.sales) / (${t}.sales + EXCLUDED.sales))::bigint,
        low = least(${t}.low, EXCLUDED.low), high = greatest(${t}.high, EXCLUDED.high)`
    : sql`sales = EXCLUDED.sales, median = EXCLUDED.median, low = EXCLUDED.low, high = EXCLUDED.high
        WHERE EXCLUDED.sales >= ${t}.sales`;
}

/**
 * Store a batch of sales: per-day medians per grade (sale_day), the primary grade's
 * past days into item_price (days without a listing price), per-copy days for
 * equipment, big sales, and, from a read's newest page (`recent`), the recent price
 * and the common rolls.
 */
async function ingestSales(t: SalesTarget, sales: Sale[], { recent, merge }: { recent: Sale[] | null; merge: Merge }) {
  const tuc = Number(t.tuc);
  const primary: Grade = tuc > 0 ? "clean" : "all";
  const today = todayUtc();

  const groups = new Map<string, number[]>();
  for (const s of sales) {
    const k = `${dayOf(s.sold_at)}|${gradeOf(s, tuc)}`;
    groups.set(k, [...(groups.get(k) ?? []), s.unit_price]);
  }
  const days = [...groups].map(([k, prices]) => {
    const [day, grade] = k.split("|");
    const sorted = prices.sort((a, b) => a - b);
    return { day, grade, sales: sorted.length, median: median(sorted), low: sorted[0], high: sorted[sorted.length - 1] };
  });
  if (days.length) {
    const json = JSON.stringify(days);
    const x = sql`jsonb_to_recordset(${json}::jsonb) AS x(day date, grade text, sales int, median bigint, low bigint, high bigint)`;
    await db.execute(sql`
      INSERT INTO sale_day (item_id, server, day, grade, sales, median, low, high)
      SELECT ${t.item_id}, ${t.server}::server, x.day, x.grade, x.sales, x.median, x.low, x.high FROM ${x}
      ON CONFLICT (item_id, server, day, grade) DO UPDATE SET ${dayMerge("sale_day", merge)}
    `);
    // History from sales for past days without a listing price (before listing history
    // began): only fills gaps and its own earlier rows.
    await db.execute(sql`
      INSERT INTO item_price (item_id, server, day, price, source, volume)
      SELECT item_id, server, day, median, ${SOURCE_SALES}, sales FROM sale_day
      WHERE item_id = ${t.item_id} AND server = ${t.server} AND grade = ${primary} AND day < ${today}::date
        AND day = ANY(${sql`ARRAY[${sql.join([...new Set(days.map((d) => d.day))].map((d) => sql`${d}`), sql`, `)}]::date[]`})
      ON CONFLICT (item_id, server, day) DO UPDATE SET price = EXCLUDED.price, source = EXCLUDED.source,
        volume = EXCLUDED.volume, updated_at = now()
        WHERE item_price.source = ${SOURCE_SALES}
    `);
  }
  if (tuc > 0) await ingestRolls(t, sales, tuc, merge);
  const big = sales.filter((x) => x.unit_price >= BIG_SALE_MIN);
  if (big.length) {
    const rows = big.map((x) => ({
      sold_at: new Date(x.sold_at * 1000).toISOString(),
      unit_price: x.unit_price,
      quantity: x.quantity,
      stats: tuc > 0 ? canonicalStats(x.stats) : null,
      grade: gradeOf(x, tuc),
    }));
    await db.execute(sql`
      INSERT INTO big_sale (item_id, server, sold_at, unit_price, quantity, stats, grade)
      SELECT ${t.item_id}, ${t.server}::server, x.sold_at, x.unit_price, x.quantity, x.stats, x.grade
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS x(sold_at timestamptz, unit_price bigint, quantity int, stats jsonb, grade text)
      ON CONFLICT DO NOTHING
    `);
  }
  if (!recent) return;

  const now = Date.now() / 1000;
  const recentOf = (grade: Grade) => {
    const g = recent.filter((s) => gradeOf(s, tuc) === grade); // newest first
    const lastDay = g.filter((s) => s.sold_at >= now - RECENT_WINDOW_S);
    const pick = lastDay.length >= RECENT_MIN_SALES ? lastDay : g.slice(0, RECENT_FALLBACK_SALES);
    if (!pick.length) return null;
    return {
      price: median(pick.map((s) => s.unit_price).sort((a, b) => a - b)),
      sales: pick.length,
      spanS: Math.round(pick[0].sold_at - pick[pick.length - 1].sold_at),
    };
  };
  const main = recentOf(primary);
  const scrolled = tuc > 0 ? recentOf("scrolled") : null;
  await db.execute(sql`
    UPDATE market_state SET recent_price = ${main?.price ?? null}, recent_scrolled = ${scrolled?.price ?? null},
      recent_sales = ${main?.sales ?? null}, recent_span_s = ${main?.spanS ?? null}, rolls = ${JSON.stringify(rollsOf(recent, tuc, priceStatsFor(t.category)))}::jsonb
    WHERE item_id = ${t.item_id} AND server = ${t.server}
  `);
}

/** A copy's stats as stored: zero stats dropped, keys sorted, slots always present. */
export function canonicalStats(stats: Record<string, number> | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(stats ?? {}).sort(([a], [b]) => a.localeCompare(b))) if (v && k !== "slots") out[k] = v;
  out.slots = stats?.slots ?? 0;
  return out;
}

/** Equipment: per-day, per-copy summaries (sale_roll_day), so particular rolls can be priced over time. */
async function ingestRolls(t: SalesTarget, sales: Sale[], tuc: number, merge: Merge) {
  const groups = new Map<string, { day: string; stats: Record<string, number>; prices: number[]; grade: Grade }>();
  for (const s of sales) {
    const stats = canonicalStats(s.stats);
    const k = `${dayOf(s.sold_at)}|${JSON.stringify(stats)}`;
    const g = groups.get(k) ?? { day: dayOf(s.sold_at), stats, prices: [], grade: gradeOf(s, tuc) };
    g.prices.push(s.unit_price);
    groups.set(k, g);
  }
  if (!groups.size) return;
  const rows = [...groups.values()].map((g) => {
    const sorted = g.prices.sort((a, b) => a - b);
    return {
      day: g.day,
      roll_key: JSON.stringify(g.stats),
      stats: g.stats,
      grade: g.grade,
      sales: sorted.length,
      median: median(sorted),
      low: sorted[0],
      high: sorted[sorted.length - 1],
    };
  });
  await db.execute(sql`
    INSERT INTO sale_roll_day (item_id, server, day, roll_key, stats, grade, sales, median, low, high)
    SELECT ${t.item_id}, ${t.server}::server, x.day, x.roll_key, x.stats, x.grade, x.sales, x.median, x.low, x.high
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS x(day date, roll_key text, stats jsonb, grade text, sales int, median bigint, low bigint, high bigint)
    ON CONFLICT (item_id, server, day, roll_key) DO UPDATE SET ${dayMerge("sale_roll_day", merge)}
  `);
}

/**
 * Equipment only: the most common copies (identical stats) among these sales, with
 * their median price. With `keys` (see priceStatsFor), copies alike in those stats are one copy.
 */
function rollsOf(sales: Sale[], tuc: number, keys: string[] | null): RollSummary[] {
  if (!sales.some((s) => s.stats && Object.keys(s.stats).length)) return [];
  const groups = new Map<string, { stats: Record<string, number> | null; prices: number[]; lastAt: number; grade: Grade }>();
  for (const s of sales) {
    const stats = keys
      ? projectStats(s.stats, keys)
      : s.stats ? Object.fromEntries(Object.entries(s.stats).filter(([, v]) => v).sort(([a], [b]) => a.localeCompare(b))) : null;
    const key = JSON.stringify(stats);
    const g = groups.get(key) ?? { stats, prices: [], lastAt: s.sold_at, grade: gradeOf(s, tuc) };
    g.prices.push(s.unit_price);
    g.lastAt = Math.max(g.lastAt, s.sold_at);
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort((a, b) => b.prices.length - a.prices.length || b.lastAt - a.lastAt)
    .slice(0, 12)
    .map((g) => ({ stats: g.stats, grade: g.grade, sales: g.prices.length, median: median(g.prices.sort((a, b) => a - b)), lastAt: g.lastAt }));
}

/* ───────────── 4. History backfill ───────────── */

async function backfillPending(): Promise<boolean> {
  const res = await db.execute(sql`
    SELECT 1 FROM market_state m JOIN item i ON i.id = m.item_id
    WHERE i.feed_status = 'active' AND NOT i.hidden AND NOT m.backfill_done AND m.backfill_before IS NOT NULL LIMIT 1
  `);
  return res.rows.length > 0;
}

async function backfill(mw: MesosWatch, affordable: () => boolean, result: SyncResult) {
  const errors = result.errors;
  const crates = crateGameIds();
  const cratesArr = crates.length ? intArray(crates) : sql`ARRAY[]::int[]`;
  // Every item back to launch: held items, then crate items, then equipment and NX
  // looks, then the rest; fewest pages first within each, so items advance together.
  // Passes repeat while calls are left, so the last few busy items still get them all.
  while (mw.left > 0 && affordable()) {
    const rows = await db.execute<SalesTarget & { backfill_before: string }>(sql`
      SELECT m.item_id, m.server, i.game_id, coalesce((i.stats ->> 'tuc')::int, 0) AS tuc, m.backfill_pages, m.backfill_before
      FROM market_state m JOIN item i ON i.id = m.item_id
      WHERE i.feed_status = 'active' AND NOT i.hidden AND NOT m.backfill_done AND m.backfill_before IS NOT NULL
      ORDER BY EXISTS (SELECT 1 FROM holding h WHERE h.item_id = i.id) DESC, (i.game_id = ANY(${cratesArr})) DESC,
        (i.tab IN ('equip', 'cash')) DESC, m.backfill_pages, m.item_id
      LIMIT ${mw.left}
    `);
    if (!rows.rows.length) return;
    let progressed = false;
    for (const t of rows.rows) {
      if (mw.left <= 0 || !affordable()) return;
      try {
        const page = await mw.sales(t.server, Number(t.game_id), { days: SALES_DAYS, before: t.backfill_before });
        await ingestSales(t, page.sales, { recent: null, merge: "add" });
        const n = page.sales.length;
        const oldest = n ? page.sales[n - 1].sold_at : null;
        const done = !page.next_before || n === 0 || (oldest != null && oldest < LAUNCH_S);
        await db.execute(sql`
          UPDATE market_state SET backfill_before = ${page.next_before == null ? null : String(page.next_before)},
            backfill_pages = backfill_pages + 1, backfill_done = ${done},
            backfill_oldest_at = coalesce(${oldest == null ? null : new Date(oldest * 1000).toISOString()}::timestamptz, backfill_oldest_at)
          WHERE item_id = ${t.item_id} AND server = ${t.server}
        `);
        result.backfillPages++;
        progressed = true;
      } catch (err) {
        if (err instanceof BudgetExhausted) throw err;
        errors.push(`backfill ${t.server} ${t.game_id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!progressed) return;
  }
}

/* ───────────── After new prices ───────────── */

/** Record index readings and refresh portfolio totals from the new prices. */
async function afterPricing(servers: Server[]) {
  for (const server of servers) {
    try {
      await Promise.all([getCrateIndices(server), getTopIndex(server), refreshSnapshots({ server })]);
    } catch (err) {
      console.error(`[market] index/snapshot refresh failed on ${server}`, err);
    }
  }
}

function intArray(ids: number[]) {
  return sql`ARRAY[${sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  )}]::int[]`;
}
