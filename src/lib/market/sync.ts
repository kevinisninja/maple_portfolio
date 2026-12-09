import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { RollSummary } from "@/db/schema";
import { SERVERS, type Server } from "@/lib/servers";
import { todayUtc } from "@/lib/dates";
import { crateGameIds, getCrateIndices, getTopIndex } from "@/lib/crates";
import { refreshSnapshots } from "@/lib/portfolio";
import { BudgetExhausted, MesosWatch, type PricesItem, type Sale } from "./client";

/**
 * The market job (every 15 minutes, .github/workflows/market-sync.yml). Each run spends at
 * most RUN_MAX_CALLS mesos.watch calls, in this order:
 *
 * 1. Hourly sweep: every active item's lowest listing and 7-day median, 60 items
 *    a call, into market_state (latest) and market_reading (hourly history). The
 *    site's current price is the lowest listing (outliers excluded); the price
 *    history (item_price) is the 7-day median.
 * 2. Paused items are rechecked daily and become active once they trade.
 * 3. Sales reads, by due time: the newest 150 sales of an item. Their recent
 *    median (clean copies for equipment) checks the lowest listing for outliers,
 *    and they fill sale_day, plus item_price history for equipment and for days
 *    before the sweep started. Busier items are read more often (6h to
 *    4 days), timed so consecutive reads overlap.
 * 4. History backfill: older sales pages, held and crate items first. Gets
 *    BACKFILL_SHARE calls of each run (more when reads are caught up). Reads and
 *    backfill only go out while the account's calls left today cover the rest of
 *    today's sweeps plus DAILY_RESERVE.
 */
export const RUN_MAX_CALLS = 45;
/** Calls left alone each day for the account owner's own use. */
const DAILY_RESERVE = 500;
const SWEEP_EVERY_MIN = 55;
const PAUSED_RECHECK_HOURS = 24;
export const READING_RETENTION_DAYS = 7;
const MIN_INTERVAL_H = 6;
const MAX_INTERVAL_H = 96;
/** The Classic World launch: no sales before this. */
const LAUNCH_S = Date.parse("2026-10-06T00:00:00Z") / 1000;
/** Sales windows asked of the API. Backfill cursors only work with the same `days`. */
const SALES_DAYS = 90;
/** Recent price: sales from the last day, or failing that the newest few. */
const RECENT_WINDOW_S = 24 * 3600;
const RECENT_MIN_SALES = 5;
const RECENT_FALLBACK_SALES = 20;
/** A lowest listing more than this many times off the recent median is ignored. */
const OUTLIER_FACTOR = 3;
/** item_price.source values the job writes. */
const SOURCE_MEDIAN = "mesos.watch";
const SOURCE_SALES = "mesos.watch:sales";
/** Sales at or above this (per piece) are kept individually in big_sale. */
export const BIG_SALE_MIN = 1_000_000;
/** Items with a big sale this week are read at least this often, so big sales surface within a day. */
const BIG_TICKET_INTERVAL_H = 24;
/** Calls per run kept for history backfill while it has work (see runMarketSync). */
const BACKFILL_SHARE = 15;

export type SyncResult = {
  calls: number;
  dailyRemaining: number | null;
  swept: number;
  activated: number;
  salesRead: number;
  backfillPages: number;
  skipped?: string;
  /** Why the run ended early: its call budget ran out, or mesos.watch's per-minute limit (429). */
  stopped?: string;
  errors: string[];
};

type Grade = "all" | "clean" | "scrolled";

export async function runMarketSync({ maxCalls = RUN_MAX_CALLS } = {}): Promise<SyncResult> {
  const result: SyncResult = { calls: 0, dailyRemaining: null, swept: 0, activated: 0, salesRead: 0, backfillPages: 0, errors: [] };
  if (!(await takeLease())) return { ...result, skipped: "Another run is in progress" };
  const mw = new MesosWatch(maxCalls);
  try {
    await ensureStateRows();
    const priced = new Set<Server>();
    try {
      // Each step adds to `result` as it goes, so a run cut short still reports what it did.
      for (const server of SERVERS) await sweep(mw, server, result, priced);
      // Each later call only goes out while today's calls left cover what's still needed
      // after it (checked per call: until the first answer, the count isn't known).
      const plan = await budgetPlan();
      const affords = (need: number) => () => mw.dailyRemaining == null || mw.dailyRemaining > need;
      // Sweeps (the site's prices) come first; reads and history backfill share the
      // rest, with BACKFILL_SHARE of each run kept for backfill while it has work, so
      // history fills in even while reads have a backlog (reads can slip a day).
      const affordable = affords(DAILY_RESERVE + plan.sweepsLeftToday);
      const keep = (await backfillPending()) && affordable() ? Math.min(BACKFILL_SHARE, mw.left) : 0;
      await readDueSales(mw, affordable, keep, result, priced);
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
    await releaseLease(result);
  }
  return result;
}

/* ───────────── Lease (runs can overlap: Hobby schedules have 15 min jitter) ───────────── */

async function takeLease(): Promise<boolean> {
  const res = await db.execute(sql`
    INSERT INTO sync_state (key, value, updated_at) VALUES ('market:lease', to_jsonb(now() + interval '5 minutes'), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      WHERE (sync_state.value #>> '{}')::timestamptz < now()
    RETURNING key
  `);
  return res.rows.length > 0;
}

/** Recent runs kept in sync_state "market:runs" (newest first), for the admin status card. */
export const RUNS_KEPT = 24;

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

/** Sweep calls still needed today, so reads and backfill never starve the site's prices. */
async function budgetPlan() {
  const res = await db.execute<{ active: number; hours: number }>(sql`
    SELECT
      (SELECT count(*) FROM item WHERE feed_status = 'active' AND game_id IS NOT NULL AND NOT hidden)::int AS active,
      extract(epoch FROM date_trunc('day', now()) + interval '1 day' - now())::float8 / 3600 AS hours
  `);
  const { active, hours } = res.rows[0];
  const sweepsPerHour = Math.ceil(Number(active) / 60) * SERVERS.length;
  return { sweepsLeftToday: Math.ceil(Number(hours) * sweepsPerHour) };
}

/* ───────────── 1–2. Hourly sweep and paused recheck ───────────── */

async function sweep(mw: MesosWatch, server: Server, result: SyncResult, priced: Set<Server>) {
  const errors = result.errors;
  let swept = 0;
  while (mw.left > 0) {
    const due = await db.execute<{ item_id: number; game_id: number; feed_status: string }>(sql`
      SELECT m.item_id, i.game_id, i.feed_status FROM market_state m JOIN item i ON i.id = m.item_id
      WHERE m.server = ${server} AND NOT i.hidden AND i.game_id IS NOT NULL AND (
        (i.feed_status = 'active' AND (m.reading_at IS NULL OR m.reading_at < now() - ${`${SWEEP_EVERY_MIN} minutes`}::interval))
        OR (i.feed_status = 'paused' AND (m.reading_at IS NULL OR m.reading_at < now() - ${`${PAUSED_RECHECK_HOURS} hours`}::interval)))
      ORDER BY m.reading_at NULLS FIRST, m.item_id
      LIMIT 60
    `);
    if (!due.rows.length) break;
    const byGameId = new Map(due.rows.map((r) => [Number(r.game_id), r]));
    const answer = await pricesIsolatingFailures(mw, server, [...byGameId.keys()], errors);
    const rows = answer.flatMap((a) => {
      const r = byGameId.get(a.item_id);
      if (!r) return [];
      const lowest = a.cheapest_unit == null ? null : Math.round(a.cheapest_unit);
      const median7d = a.typical == null ? null : Math.round(a.typical);
      return [{ item_id: Number(r.item_id), status: r.feed_status, lowest, median7d, sales7d: a.sales ?? 0, listings: a.listings ?? 0 }];
    });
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

async function writeReadings(server: Server, rows: ReadingRow[], unanswered: number[]) {
  const today = todayUtc();
  const json = JSON.stringify(rows);
  const x = sql`jsonb_to_recordset(${json}::jsonb) AS x(item_id int, status text, lowest bigint, median7d bigint, sales7d int, listings int)`;
  // The site's price: the lowest listing, unless it's a joke or mistake (more than
  // OUTLIER_FACTOR off the recent sales median), then that median. With no sales to
  // check against, a listing alone doesn't set a price.
  await db.execute(sql`
    UPDATE market_state m SET reading_at = now(), lowest = x.lowest, median_7d = x.median7d, sales_7d = x.sales7d,
      listings = x.listings,
      current_price = CASE
        WHEN coalesce(m.recent_price, x.median7d) IS NULL THEN NULL
        WHEN x.lowest IS NULL THEN coalesce(m.recent_price, x.median7d)
        WHEN x.lowest > coalesce(m.recent_price, x.median7d) * ${OUTLIER_FACTOR}
          OR x.lowest * ${OUTLIER_FACTOR} < coalesce(m.recent_price, x.median7d) THEN coalesce(m.recent_price, x.median7d)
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
  // Price history (item_price, one row a day): the 7-day median, overwritten each
  // sweep, so a day ends on its last reading. Equipment has no 7-day median (copies
  // differ); its history comes from clean-copy sales instead (ingestSales).
  await db.execute(sql`
    INSERT INTO item_price (item_id, server, day, price, source, volume)
    SELECT x.item_id, ${server}::server, ${today}::date, x.median7d, ${SOURCE_MEDIAN}, x.sales7d
    FROM ${x} WHERE x.median7d IS NOT NULL
    ON CONFLICT (item_id, server, day) DO UPDATE SET price = EXCLUDED.price, source = EXCLUDED.source,
      volume = EXCLUDED.volume, updated_at = now()
      WHERE item_price.source <> 'manual'
  `);
}

/* ───────────── 3. Sales reads ───────────── */

type SalesTarget = { item_id: number; server: Server; game_id: number; tuc: number; backfill_pages: number };

async function readDueSales(mw: MesosWatch, affordable: () => boolean, keep: number, result: SyncResult, priced: Set<Server>) {
  const errors = result.errors;
  // Already read once and no sales this week on this world (per the hourly sweep):
  // nothing new to read, so don't spend a call; look again after the longest interval.
  await db.execute(sql`
    UPDATE market_state SET next_due_at = now() + ${`${MAX_INTERVAL_H} hours`}::interval
    WHERE next_due_at <= now() AND backfill_pages > 0 AND reading_at IS NOT NULL AND coalesce(sales_7d, 0) = 0
  `);
  const crates = crateGameIds();
  const due = await db.execute<SalesTarget>(sql`
    SELECT m.item_id, m.server, i.game_id, coalesce((i.stats ->> 'tuc')::int, 0) AS tuc, m.backfill_pages
    FROM market_state m JOIN item i ON i.id = m.item_id
    WHERE i.feed_status = 'active' AND NOT i.hidden AND i.game_id IS NOT NULL AND m.next_due_at <= now()
    ORDER BY (EXISTS (SELECT 1 FROM holding h WHERE h.item_id = m.item_id)) DESC,
      (i.game_id = ANY(${crates.length ? intArray(crates) : sql`ARRAY[]::int[]`})) DESC,
      coalesce(m.sales_7d, 0) DESC, m.next_due_at, m.item_id
    LIMIT ${Math.max(0, mw.left - keep)}
  `);
  for (const t of due.rows) {
    if (mw.left <= keep || !affordable()) break;
    try {
      const page = await mw.sales(t.server, Number(t.game_id), { days: SALES_DAYS });
      await ingestSales(t, page.sales, { recent: true });
      const n = page.sales.length;
      // Sales per hour, from the span this page covers (or the whole window when it isn't full).
      const spanH = page.next_before && n > 1 ? Math.max(1, (page.sales[0].sold_at - page.sales[n - 1].sold_at) / 3600) : SALES_DAYS * 24;
      const perHour = n / spanH;
      const bigTicket = page.sales.some((x) => x.unit_price >= BIG_SALE_MIN && x.sold_at >= Date.now() / 1000 - 7 * 86400);
      const intervalH = Math.min(
        perHour > 0 ? clamp((0.8 * 150) / perHour, MIN_INTERVAL_H, MAX_INTERVAL_H) : MAX_INTERVAL_H,
        bigTicket ? BIG_TICKET_INTERVAL_H : MAX_INTERVAL_H,
      );
      const oldest = n ? page.sales[n - 1].sold_at : null;
      // The first read also starts the history backfill from where this page ends.
      const startBackfill = Number(t.backfill_pages) === 0;
      const done = !page.next_before || (oldest != null && oldest < LAUNCH_S);
      await db.execute(sql`
        UPDATE market_state SET last_sync_at = now(), next_due_at = now() + ${`${Math.round(intervalH * 60)} minutes`}::interval,
          last_error = NULL
          ${startBackfill ? sql`, backfill_before = ${page.next_before == null ? null : String(page.next_before)}, backfill_pages = 1,
            backfill_oldest_at = ${oldest == null ? null : new Date(oldest * 1000).toISOString()}::timestamptz, backfill_done = ${done}` : sql``}
        WHERE item_id = ${t.item_id} AND server = ${t.server}
      `);
      result.salesRead++;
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

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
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
 * Store a page of sales: per-day medians per grade (sale_day), the primary
 * grade's past days into item_price, and, for the newest page, the recent price
 * and the common rolls.
 */
async function ingestSales(t: SalesTarget, sales: Sale[], { recent }: { recent: boolean }) {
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
    // A day split across pages keeps whichever page saw more of it.
    await db.execute(sql`
      INSERT INTO sale_day (item_id, server, day, grade, sales, median, low, high)
      SELECT ${t.item_id}, ${t.server}::server, x.day, x.grade, x.sales, x.median, x.low, x.high FROM ${x}
      ON CONFLICT (item_id, server, day, grade) DO UPDATE SET sales = EXCLUDED.sales, median = EXCLUDED.median,
        low = EXCLUDED.low, high = EXCLUDED.high
        WHERE EXCLUDED.sales >= sale_day.sales
    `);
    // History from sales, for days the sweep didn't cover (before it started, and
    // equipment): only fills gaps and its own earlier rows.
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
  if (tuc > 0) await ingestRolls(t, sales, tuc);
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
    const g = sales.filter((s) => gradeOf(s, tuc) === grade); // newest first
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
      recent_sales = ${main?.sales ?? null}, recent_span_s = ${main?.spanS ?? null}, rolls = ${JSON.stringify(rollsOf(sales, tuc))}::jsonb
    WHERE item_id = ${t.item_id} AND server = ${t.server}
  `);
  if (main && tuc > 0) {
    // Equipment: today's history point is the recent clean-copy median.
    await db.execute(sql`
      INSERT INTO item_price (item_id, server, day, price, source, volume)
      VALUES (${t.item_id}, ${t.server}::server, ${today}::date, ${main.price}, ${SOURCE_SALES}, ${main.sales})
      ON CONFLICT (item_id, server, day) DO UPDATE SET price = EXCLUDED.price, source = EXCLUDED.source,
        volume = EXCLUDED.volume, updated_at = now()
        WHERE item_price.source = ${SOURCE_SALES}
    `);
  }
}

/** A copy's stats as stored: zero stats dropped, keys sorted, slots always present. */
export function canonicalStats(stats: Record<string, number> | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(stats ?? {}).sort(([a], [b]) => a.localeCompare(b))) if (v && k !== "slots") out[k] = v;
  out.slots = stats?.slots ?? 0;
  return out;
}

/** Equipment: per-day, per-copy summaries (sale_roll_day), so particular rolls can be priced over time. */
async function ingestRolls(t: SalesTarget, sales: Sale[], tuc: number) {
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
    ON CONFLICT (item_id, server, day, roll_key) DO UPDATE SET sales = EXCLUDED.sales, median = EXCLUDED.median,
      low = EXCLUDED.low, high = EXCLUDED.high
      WHERE EXCLUDED.sales >= sale_roll_day.sales
  `);
}

/** Equipment only: the most common copies (identical stats) among these sales, with their median price. */
function rollsOf(sales: Sale[], tuc: number): RollSummary[] {
  if (!sales.some((s) => s.stats && Object.keys(s.stats).length)) return [];
  const groups = new Map<string, { stats: Record<string, number> | null; prices: number[]; lastAt: number; grade: Grade }>();
  for (const s of sales) {
    const stats = s.stats ? Object.fromEntries(Object.entries(s.stats).filter(([, v]) => v).sort(([a], [b]) => a.localeCompare(b))) : null;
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
  const calls = mw.left;
  if (calls <= 0 || !affordable()) return;
  const crates = crateGameIds();
  const cratesArr = crates.length ? intArray(crates) : sql`ARRAY[]::int[]`;
  // Held items, then crate items, then Zenith (cheap), then NX looks, then other equipment.
  // Windia's busiest items are capped: walking all of their history would take weeks of calls.
  const rows = await db.execute<SalesTarget & { backfill_before: string; cap_pages: number; floor_s: number }>(sql`
    SELECT m.item_id, m.server, i.game_id, coalesce((i.stats ->> 'tuc')::int, 0) AS tuc, m.backfill_pages, m.backfill_before,
      CASE WHEN p.held OR p.crate OR m.server = 'zenith' OR p.nx THEN 400 WHEN i.tab = 'equip' THEN 60 ELSE 10 END AS cap_pages,
      CASE WHEN p.held OR p.crate OR m.server = 'zenith' OR p.nx OR i.tab <> 'equip' THEN ${LAUNCH_S}
        ELSE extract(epoch FROM now() - interval '30 days')::int END AS floor_s
    FROM market_state m JOIN item i ON i.id = m.item_id
    CROSS JOIN LATERAL (SELECT
      EXISTS (SELECT 1 FROM holding h WHERE h.item_id = i.id) AS held,
      i.game_id = ANY(${cratesArr}) AS crate,
      (i.tab = 'cash' OR (i.tab = 'equip' AND coalesce((i.stats ->> 'tuc')::int, 0) = 0)) AS nx) p
    WHERE i.feed_status = 'active' AND NOT i.hidden AND NOT m.backfill_done AND m.backfill_before IS NOT NULL
    ORDER BY p.held DESC, p.crate DESC, (m.server = 'zenith') DESC, p.nx DESC, (i.tab = 'equip') DESC, m.backfill_pages, m.item_id
    LIMIT ${calls}
  `);
  for (const t of rows.rows) {
    if (mw.left <= 0 || !affordable()) break;
    try {
      const page = await mw.sales(t.server, Number(t.game_id), { days: SALES_DAYS, before: t.backfill_before });
      await ingestSales(t, page.sales, { recent: false });
      const n = page.sales.length;
      const oldest = n ? page.sales[n - 1].sold_at : null;
      const done =
        !page.next_before || n === 0 || (oldest != null && oldest < Number(t.floor_s)) || Number(t.backfill_pages) + 1 >= Number(t.cap_pages);
      await db.execute(sql`
        UPDATE market_state SET backfill_before = ${page.next_before == null ? null : String(page.next_before)},
          backfill_pages = backfill_pages + 1, backfill_done = ${done},
          backfill_oldest_at = coalesce(${oldest == null ? null : new Date(oldest * 1000).toISOString()}::timestamptz, backfill_oldest_at)
        WHERE item_id = ${t.item_id} AND server = ${t.server}
      `);
      result.backfillPages++;
    } catch (err) {
      if (err instanceof BudgetExhausted) throw err;
      errors.push(`backfill ${t.server} ${t.game_id}: ${err instanceof Error ? err.message : String(err)}`);
    }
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
