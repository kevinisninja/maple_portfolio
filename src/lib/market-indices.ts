import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import type { IndexParts } from "@/db/schema";
import { SERVERS, type Server } from "@/lib/servers";
import { shiftDay, todayUtc } from "@/lib/dates";
import { CRATES, isReleased } from "@/lib/crates";
import { weightedMedian } from "@/lib/market/queries";
import defs from "../../data/indices.json";
import shop from "../../data/nx-shop.json";

/**
 * Market indices (data/indices.json): daily baskets of items, rebuilt from the
 * sales history (sale_day, and sale_roll_day for stat-filtered components) into
 * index_day. Each index has
 *   value  the basket's meso total (Σ component prices)
 *   level  a chained index, 100 on its first priced day. Each day moves it by the
 *          weighted geometric mean of its components' day-over-day price changes,
 *          over the components priced both days, so components can start trading or
 *          go quiet without making it jump (CPI-style elementary aggregates).
 * The composite (Maple CPI) chains the indices' levels the same way, by index weight.
 *
 * The market job keeps the last two weeks up to date (updateRecent); a full rebuild
 * from launch (/api/cron/indices) replaces the whole history, e.g. once the sales
 * backfill has finished or after a basket changes.
 *
 * A component's price moves only on days it sells: the sales-weighted median of that
 * day's sales, widened to the last 3 then 7 days when that's under MIN_SALES. Other
 * days carry its last price for up to CARRY_DAYS (stale after STALE_DAYS).
 */
const MIN_SALES = 3;
const WINDOWS = [1, 3, 7];
const CARRY_DAYS = 14;
/** A carried price this many days old is shown as stale. */
const STALE_DAYS = 3;
const NX_TOP_N = 100;
/** Rebuild at most this often from the market job. */
const REBUILD_EVERY_H = 6;
const STATE_KEY = "market_indices";

type StatRange = [number, number | null];
export type ComponentDef = {
  label: string;
  items?: number[];
  match?: { category: string; jobs?: number[] };
  grade?: "clean" | "scrolled";
  stats?: Record<string, StatRange>;
  weight?: number;
};
export type IndexDef = {
  key: string;
  name: string;
  description: string;
  components?: ComponentDef[];
  source?: "nx-shop" | "nx-100";
};
type Defs = {
  launch: string;
  composite: { key: string; name: string; description: string; weights: Record<string, number> };
  indices: IndexDef[];
};

export const INDEX_DEFS = defs as unknown as Defs;
export const COMPOSITE = INDEX_DEFS.composite;
export const NX_TOP_KEY = "nx-100";

export function getIndexDef(key: string): IndexDef | undefined {
  return INDEX_DEFS.indices.find((d) => d.key === key);
}

/** The components of an index, with nx-shop expanded (nx-100 picks its own each day). */
export function componentsOf(def: IndexDef): ComponentDef[] {
  if (def.source === "nx-shop") return shop.nx.map((r) => ({ label: r.name, items: [r.gameId] }));
  return def.components ?? [];
}

/* ───────────── Pure computation ───────────── */

type Pair = { median: number; sales: number };
type DayPrice = { price: number | null; sales: number; stale: boolean };

function daysFrom(first: string, last: string): string[] {
  const out: string[] = [];
  for (let d = first; d <= last; d = shiftDay(d, 1)) out.push(d);
  return out;
}

/** One component's daily price over `days`, from its sales pairs by day. */
export function priceSeries(byDay: Map<string, Pair[]>, days: string[]): DayPrice[] {
  const out: DayPrice[] = [];
  let last: { price: number; i: number } | null = null;
  days.forEach((day, i) => {
    const sales = (byDay.get(day) ?? []).reduce((s, p) => s + p.sales, 0);
    // Only a day with sales moves the price, so a quiet day can't shift it as old sales leave the window.
    if (sales > 0) {
      for (const w of WINDOWS) {
        const pairs = days.slice(Math.max(0, i - w + 1), i + 1).flatMap((d) => byDay.get(d) ?? []);
        if (pairs.reduce((s, p) => s + p.sales, 0) >= MIN_SALES) {
          last = { price: weightedMedian(pairs), i };
          break;
        }
      }
    }
    if (last && i - last.i <= CARRY_DAYS) out.push({ price: last.price, sales, stale: i - last.i >= STALE_DAYS });
    else out.push({ price: null, sales, stale: false });
  });
  return out;
}

/**
 * Chain day-over-day ratios into a level, 100 on the first day `ratio` is defined.
 * `ratio(i)` is day i's change against day i−1 (1 when nothing is comparable), or
 * null before the index has started.
 */
function chain(n: number, started: (i: number) => boolean, ratio: (i: number) => number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < n; i++) {
    const prev = out[i - 1] ?? null;
    if (!started(i)) out.push(null);
    else if (prev == null) out.push(100);
    else out.push(prev * ratio(i));
  }
  return out;
}

/** exp(Σ w·ln(r) / Σ w): the weighted geometric mean of the ratios, 1 when empty. */
function geoMean(items: { w: number; r: number }[]): number {
  const total = items.reduce((s, x) => s + x.w, 0);
  return total ? Math.exp(items.reduce((s, x) => s + x.w * Math.log(x.r), 0) / total) : 1;
}

export type IndexRow = {
  key: string;
  day: string;
  value: number | null;
  level: number;
  priced: number;
  total: number;
  sales: number;
  parts: IndexParts | null;
};

function basketRows(key: string, comps: ComponentDef[], series: DayPrice[][], days: string[]): IndexRow[] {
  const weights = comps.map((c) => c.weight ?? 1);
  const levels = chain(
    days.length,
    (i) => series.some((s) => s[i].price != null),
    (i) =>
      geoMean(
        series.flatMap((s, c) => {
          const a = s[i - 1]?.price;
          const b = s[i].price;
          return a && b ? [{ w: weights[c], r: b / a }] : [];
        }),
      ),
  );
  return days.flatMap((day, i) => {
    const level = levels[i];
    if (level == null) return [];
    const parts: IndexParts = {};
    comps.forEach((c, j) => (parts[c.label] = series[j][i]));
    const priced = series.filter((s) => s[i].price != null);
    return [
      {
        key,
        day,
        value: Math.round(priced.reduce((s, x) => s + x[i].price!, 0)),
        level,
        priced: priced.length,
        total: comps.length,
        sales: series.reduce((s, x) => s + x[i].sales, 0),
        parts,
      },
    ];
  });
}

/** NX 100: each day's top 100 crate rewards; the level compares them with the same items the day before. */
function topRows(items: { name: string; from: string; series: DayPrice[] }[], days: string[]): IndexRow[] {
  const tops = days.map((day, i) =>
    items
      .filter((it) => it.from <= day && it.series[i].price != null)
      .sort((a, b) => b.series[i].price! - a.series[i].price!)
      .slice(0, NX_TOP_N),
  );
  const levels = chain(
    days.length,
    (i) => tops[i].length > 0,
    (i) =>
      geoMean(
        (tops[i - 1] ?? []).flatMap((it) => {
          const a = it.series[i - 1].price;
          const b = it.series[i].price;
          return a && b ? [{ w: 1, r: b / a }] : [];
        }),
      ),
  );
  return days.flatMap((day, i) => {
    const level = levels[i];
    if (level == null) return [];
    const parts: IndexParts = {};
    for (const it of tops[i]) parts[it.name] = it.series[i];
    return [
      {
        key: NX_TOP_KEY,
        day,
        value: Math.round(tops[i].reduce((s, it) => s + it.series[i].price!, 0)),
        level,
        priced: tops[i].length,
        total: items.filter((it) => it.from <= day).length,
        sales: tops[i].reduce((s, it) => s + it.series[i].sales, 0),
        parts,
      },
    ];
  });
}

/** The composite: the indices' levels chained by their weights. */
export function compositeRows(rows: IndexRow[], days: string[]): IndexRow[] {
  const levelOf = new Map(rows.map((r) => [`${r.key}|${r.day}`, r.level]));
  const weights = Object.entries(COMPOSITE.weights);
  const levels = chain(
    days.length,
    (i) => weights.some(([k]) => levelOf.has(`${k}|${days[i]}`)),
    (i) =>
      geoMean(
        weights.flatMap(([k, w]) => {
          const a = levelOf.get(`${k}|${days[i - 1]}`);
          const b = levelOf.get(`${k}|${days[i]}`);
          return a && b ? [{ w, r: b / a }] : [];
        }),
      ),
  );
  return days.flatMap((day, i) => {
    const level = levels[i];
    if (level == null) return [];
    const today = rows.filter((r) => r.day === day && r.key in COMPOSITE.weights);
    return [
      {
        key: COMPOSITE.key,
        day,
        value: null,
        level,
        priced: today.length,
        total: weights.length,
        sales: today.reduce((s, r) => s + r.sales, 0),
        parts: null,
      },
    ];
  });
}

/* ───────────── Loading sales ───────────── */

const intArray = (ids: number[]) => sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::int[]`;

/** Game IDs of every catalog equip in a category, optionally only for some jobs (reqJob bit flags). */
async function resolveMatch(match: NonNullable<ComponentDef["match"]>): Promise<number[]> {
  const mask = (match.jobs ?? []).reduce((m, j) => m | j, 0);
  const res = await db.execute<{ game_id: number }>(sql`
    SELECT game_id FROM item
    WHERE category = ${match.category} AND game_id IS NOT NULL AND NOT hidden
      ${mask ? sql`AND (coalesce((stats ->> 'reqJob')::int, 0) & ${mask}) <> 0` : sql``}
  `);
  return res.rows.map((r) => Number(r.game_id));
}

type SaleDayRow = { game_id: number; day: string; grade: string; sales: number; median: number };

/** Daily sales rows for these items on one server, from `since`. */
async function loadSaleDays(server: Server, gameIds: number[], since: string): Promise<SaleDayRow[]> {
  if (!gameIds.length) return [];
  const res = await db.execute<SaleDayRow>(sql`
    SELECT i.game_id, d.day::text AS day, d.grade, d.sales, d.median::float8 AS median
    FROM sale_day d JOIN item i ON i.id = d.item_id
    WHERE d.server = ${server} AND d.day >= ${since} AND i.game_id = ANY(${intArray(gameIds)})
  `);
  return res.rows.map((r) => ({ ...r, game_id: Number(r.game_id), sales: Number(r.sales), median: Number(r.median) }));
}

/** Per stat-filtered component: matching copies' daily sales, from sale_roll_day. One query for all of them. */
async function loadRollPairs(server: Server, comps: { idx: number; ids: number[]; def: ComponentDef }[], since: string) {
  const out = new Map<number, Map<string, Pair[]>>();
  const parts: SQL[] = [];
  for (const { idx, ids, def } of comps) {
    if (!ids.length) continue;
    const conds = [sql`r.server = ${server}`, sql`r.day >= ${since}`, sql`i.game_id = ANY(${intArray(ids)})`];
    if (def.grade) conds.push(sql`r.grade = ${def.grade}`);
    for (const [k, [lo, hi]] of Object.entries(def.stats ?? {})) {
      conds.push(sql`coalesce((r.stats ->> ${k})::int, 0) >= ${lo}`);
      if (hi != null) conds.push(sql`coalesce((r.stats ->> ${k})::int, 0) <= ${hi}`);
    }
    parts.push(sql`SELECT ${idx}::int AS c, r.day::text AS day, r.sales, r.median::float8 AS median
      FROM sale_roll_day r JOIN item i ON i.id = r.item_id WHERE ${sql.join(conds, sql` AND `)}`);
  }
  if (!parts.length) return out;
  const res = await db.execute<{ c: number; day: string; sales: number; median: number }>(sql.join(parts, sql` UNION ALL `));
  for (const r of res.rows) {
    const byDay = out.get(Number(r.c)) ?? new Map<string, Pair[]>();
    byDay.set(r.day, [...(byDay.get(r.day) ?? []), { median: Number(r.median), sales: Number(r.sales) }]);
    out.set(Number(r.c), byDay);
  }
  return out;
}

function pairsByDay(rowsByGameId: Map<number, SaleDayRow[]>, ids: number[], grade?: string): Map<string, Pair[]> {
  const out = new Map<string, Pair[]>();
  for (const id of ids) {
    for (const r of rowsByGameId.get(id) ?? []) {
      if (grade && r.grade !== grade) continue;
      out.set(r.day, [...(out.get(r.day) ?? []), { median: r.median, sales: r.sales }]);
    }
  }
  return out;
}

/* ───────────── Rebuild ───────────── */

/**
 * Every index (and the composite) for one server, from `from` to today. Levels start
 * at 100 on each index's first priced day in that range; updateRecent rescales them
 * to continue the stored history.
 */
export async function computeIndices(server: Server, from = INDEX_DEFS.launch): Promise<IndexRow[]> {
  const days = daysFrom(from, todayUtc());
  // Sales from a week earlier, so the first days' 7-day windows are full.
  const since = shiftDay(from, -7);

  // Resolve every component's items.
  const resolved = await Promise.all(
    INDEX_DEFS.indices.map(async (def) =>
      Promise.all(
        componentsOf(def).map(async (c) => ({
          def: c,
          ids: [...new Set([...(c.items ?? []), ...(c.match ? await resolveMatch(c.match) : [])])],
        })),
      ),
    ),
  );

  // NX 100 universe: rewards of released crates, eligible from their first crate's release day.
  const firstSeen = new Map<number, string>();
  for (const crate of CRATES.filter((c) => isReleased(c))) {
    for (const r of crate.items) {
      if (r.gameId == null) continue;
      const prev = firstSeen.get(r.gameId);
      if (!prev || crate.availableFrom < prev) firstSeen.set(r.gameId, crate.availableFrom);
    }
  }

  const plain = resolved.flat().filter((c) => !c.def.stats);
  const flatIds = [...new Set([...plain.flatMap((c) => c.ids), ...firstSeen.keys()])];
  const statComps = resolved.flat().flatMap((c, idx) => (c.def.stats ? [{ idx, ...c }] : []));
  const [saleRows, rollPairs] = await Promise.all([loadSaleDays(server, flatIds, since), loadRollPairs(server, statComps, since)]);
  const rowsByGameId = new Map<number, SaleDayRow[]>();
  for (const r of saleRows) rowsByGameId.set(r.game_id, [...(rowsByGameId.get(r.game_id) ?? []), r]);

  const rows: IndexRow[] = [];
  let flatIdx = 0;
  INDEX_DEFS.indices.forEach((def, i) => {
    const comps = resolved[i];
    const series = comps.map((c) => {
      const idx = flatIdx++;
      const byDay = c.def.stats ? (rollPairs.get(idx) ?? new Map()) : pairsByDay(rowsByGameId, c.ids, c.def.grade);
      return priceSeries(byDay, days);
    });
    if (def.source === "nx-100") {
      // Parts are keyed by game ID (names repeat in the catalog); pages look the names up.
      const items = [...firstSeen].map(([gameId, from]) => ({
        name: String(gameId),
        from,
        series: priceSeries(pairsByDay(rowsByGameId, [gameId]), days),
      }));
      rows.push(...topRows(items, days));
    } else {
      rows.push(...basketRows(def.key, comps.map((c) => c.def), series, days));
    }
  });
  rows.push(...compositeRows(rows, days));
  return rows;
}

async function upsertRows(server: Server, rows: IndexRow[]) {
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    await db.execute(sql`
      INSERT INTO index_day (key, server, day, value, level, priced, total, sales, parts)
      SELECT x.key, ${server}::server, x.day, x.value, x.level, x.priced, x.total, x.sales, x.parts
      FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
        AS x(key text, day date, value bigint, level float8, priced int, total int, sales int, parts jsonb)
      ON CONFLICT (key, server, day) DO UPDATE SET
        value = EXCLUDED.value, level = EXCLUDED.level, priced = EXCLUDED.priced,
        total = EXCLUDED.total, sales = EXCLUDED.sales, parts = EXCLUDED.parts
    `);
  }
}

/** A full rebuild's write: replaces each index's whole history. */
async function replaceRows(server: Server, rows: IndexRow[]) {
  await upsertRows(server, rows);
  const keys = [...new Set(rows.map((r) => r.key))];
  // Drop indices no longer defined, and days before an index's (possibly later) start.
  const first: Record<string, string> = {};
  for (const r of rows) if (!first[r.key] || r.day < first[r.key]) first[r.key] = r.day;
  await db.execute(sql`
    DELETE FROM index_day WHERE server = ${server}
      AND NOT (key = ANY(${sql`ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]`}))
  `);
  await db.execute(sql`
    DELETE FROM index_day d USING jsonb_each_text(${JSON.stringify(first)}::jsonb) AS f(key, first)
    WHERE d.server = ${server} AND d.key = f.key AND d.day < f.first::date
  `);
}

/**
 * An update rewrites the last RECENT_DAYS days: sales reach the database up to 4 days
 * late (quiet items are read every 96 hours), so recent days are still filling in.
 * Older days are left as stored. It computes LOOKBACK days further back so carried
 * prices and 7-day windows come out as they would in a full rebuild.
 */
const RECENT_DAYS = 14;
const LOOKBACK = CARRY_DAYS + 7;

/**
 * Recompute the last RECENT_DAYS days and continue each index's stored history: the
 * new levels are scaled so the day before the rewritten range matches its stored
 * level. An index with no stored history yet starts at 100 at the start of the
 * computed range; a full rebuild later re-bases everything on launch.
 */
async function updateRecent(server: Server): Promise<number> {
  const today = todayUtc();
  const max = (a: string, b: string) => (a > b ? a : b);
  const writeFrom = max(INDEX_DEFS.launch, shiftDay(today, -(RECENT_DAYS - 1)));
  const rows = await computeIndices(server, max(INDEX_DEFS.launch, shiftDay(writeFrom, -LOOKBACK)));
  const anchors = await db.execute<{ key: string; day: string; level: number }>(sql`
    SELECT DISTINCT ON (key) key, day::text AS day, level FROM index_day
    WHERE server = ${server} AND day < ${writeFrom} ORDER BY key, day DESC
  `);
  const anchorOf = new Map(anchors.rows.map((a) => [a.key, { day: a.day, level: Number(a.level) }]));
  const out: IndexRow[] = [];
  for (const key of new Set(rows.map((r) => r.key))) {
    const own = rows.filter((r) => r.key === key);
    const anchor = anchorOf.get(key);
    if (!anchor) {
      out.push(...own);
      continue;
    }
    // The computed level on the anchor day (or the nearest computed day before the rewritten range).
    const base = own.find((r) => r.day === anchor.day) ?? own.filter((r) => r.day < writeFrom).at(-1) ?? own[0];
    const scale = anchor.level / base.level;
    out.push(...own.filter((r) => r.day >= writeFrom).map((r) => ({ ...r, level: r.level * scale })));
  }
  await upsertRows(server, out);
  return out.length;
}

export type RebuildResult = { mode: "full" | "recent"; servers: Record<string, number>; ms: number };

/**
 * full: recompute every index from launch and replace its history (after the sales
 * backfill finishes, or after changing a basket). recent: rewrite the last two weeks.
 */
export async function rebuildMarketIndices(mode: "full" | "recent"): Promise<RebuildResult> {
  const t0 = Date.now();
  const servers: Record<string, number> = {};
  for (const server of SERVERS) {
    if (mode === "full") {
      const rows = await computeIndices(server);
      await replaceRows(server, rows);
      servers[server] = rows.length;
    } else {
      servers[server] = await updateRecent(server);
    }
  }
  await db.execute(sql`
    INSERT INTO sync_state (key, value, updated_at) VALUES (${STATE_KEY}, ${JSON.stringify({ builtAt: Date.now(), mode })}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `);
  return { mode, servers, ms: Date.now() - t0 };
}

/** Update the recent days when the last build is older than REBUILD_EVERY_H (the market job calls this after each run). */
export async function maybeUpdateMarketIndices(): Promise<RebuildResult | null> {
  const res = await db.execute<{ age_h: number }>(
    sql`SELECT extract(epoch FROM now() - updated_at) / 3600 AS age_h FROM sync_state WHERE key = ${STATE_KEY}`,
  );
  const age = res.rows[0] ? Number(res.rows[0].age_h) : Infinity;
  return age >= REBUILD_EVERY_H ? rebuildMarketIndices("recent") : null;
}

/* ───────────── Reading ───────────── */

export type LevelPoint = { day: string; level: number; value: number | null; priced: number; total: number; sales: number };

/** Every index's daily series on one server (no parts), by key. */
export async function loadIndexSeries(server: Server): Promise<Map<string, LevelPoint[]>> {
  const res = await db.execute<LevelPoint & { key: string }>(sql`
    SELECT key, day::text AS day, level, value::float8 AS value, priced, total, sales
    FROM index_day WHERE server = ${server} ORDER BY key, day
  `);
  const out = new Map<string, LevelPoint[]>();
  for (const r of res.rows) {
    const p: LevelPoint = {
      day: r.day,
      level: Number(r.level),
      value: r.value == null ? null : Number(r.value),
      priced: Number(r.priced),
      total: Number(r.total),
      sales: Number(r.sales),
    };
    out.set(r.key, [...(out.get(r.key) ?? []), p]);
  }
  return out;
}

/** One index's component prices over its last `days` stored days, oldest first. */
export async function loadIndexParts(server: Server, key: string, days = 31): Promise<{ day: string; parts: IndexParts }[]> {
  const res = await db.execute<{ day: string; parts: IndexParts | null }>(sql`
    SELECT day::text AS day, parts FROM index_day
    WHERE server = ${server} AND key = ${key} ORDER BY day DESC LIMIT ${days}
  `);
  return res.rows.reverse().map((r) => ({ day: r.day, parts: r.parts ?? {} }));
}

/** Level `n` stored days before the last, or null. */
export function levelAgo(points: LevelPoint[], n: number): number | null {
  return points.length > n ? points[points.length - 1 - n].level : null;
}

/** Item page IDs for single-item components, by game ID. */
export async function itemIdsByGameId(gameIds: number[]): Promise<Map<number, number>> {
  if (!gameIds.length) return new Map();
  const res = await db.execute<{ id: number; game_id: number }>(sql`SELECT id, game_id FROM item WHERE game_id = ANY(${intArray(gameIds)})`);
  return new Map(res.rows.map((r) => [Number(r.game_id), Number(r.id)]));
}
