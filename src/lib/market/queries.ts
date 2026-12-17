import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { RollSummary } from "@/db/schema";
import type { Server } from "@/lib/servers";
import { projectStats } from "./price-stats";

export type MarketView = typeof schema.marketState.$inferSelect & {
  /** Listings at the hourly reading closest to 24 hours ago (at least 20h old), if any. */
  listingsDayAgo: number | null;
  /** First day of listing-price history (earlier days are sales medians), if any. */
  listingHistoryFrom: string | null;
};

/** The market job's latest view of one item on one world, or null if it hasn't been read. */
export async function getMarketState(itemId: number, server: Server): Promise<MarketView | null> {
  const [row, extra] = await Promise.all([
    db.query.marketState.findFirst({
      where: and(eq(schema.marketState.itemId, itemId), eq(schema.marketState.server, server)),
    }),
    db.execute<{ listings_day_ago: number | null; listing_from: string | null }>(sql`
      SELECT
        (SELECT listings FROM market_reading WHERE item_id = ${itemId} AND server = ${server}
          AND at <= now() - interval '20 hours' AND at >= now() - interval '30 hours' ORDER BY at DESC LIMIT 1) AS listings_day_ago,
        (SELECT min(day)::text FROM item_price WHERE item_id = ${itemId} AND server = ${server}
          AND source = 'mesos.watch:listing') AS listing_from
    `),
  ]);
  if (!row) return null;
  const e = extra.rows[0];
  return {
    ...row,
    listingsDayAgo: e?.listings_day_ago == null ? null : Number(e.listings_day_ago),
    listingHistoryFrom: e?.listing_from ?? null,
  };
}

/** Stat keys as mesos.watch names them, in display order, with our labels. */
export const ROLL_STATS: [string, string][] = [
  ["watk", "ATT"],
  ["matk", "M.ATT"],
  ["str", "STR"],
  ["dex", "DEX"],
  ["int", "INT"],
  ["luk", "LUK"],
  ["crit_rate", "Crit"],
  ["crit_damage", "Crit dmg"],
  ["acc", "Acc"],
  ["avoid", "Avoid"],
  ["speed", "Speed"],
  ["jump", "Jump"],
  ["hp", "HP"],
  ["mp", "MP"],
  ["wdef", "W.DEF"],
  ["mdef", "M.DEF"],
];

/** "ATT 67 · STR 3 · 5 slots" */
export function describeRoll(stats: Record<string, number> | null): string {
  if (!stats) return "No stats";
  const parts = ROLL_STATS.filter(([k]) => stats[k]).map(([k, label]) => `${label} ${stats[k]}`);
  parts.push(`${stats.slots ?? 0} slot${stats.slots === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/**
 * Stored "recent sales by roll" regrouped by `keys` (see priceStatsFor): copies alike
 * in those stats become one row, its median the sales-weighted median of the rows merged.
 */
export function groupRolls(rolls: RollSummary[], keys: string[] | null): RollSummary[] {
  if (!keys) return rolls;
  const groups = new Map<string, RollSummary[]>();
  for (const r of rolls) {
    const k = JSON.stringify(projectStats(r.stats, keys));
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()]
    .map((g) => ({
      stats: projectStats(g[0].stats, keys),
      grade: g[0].grade,
      sales: g.reduce((s, r) => s + r.sales, 0),
      median: weightedMedian(g),
      lastAt: Math.max(...g.map((r) => r.lastAt)),
    }))
    .sort((a, b) => b.sales - a.sales || b.lastAt - a.lastAt);
}

/* ───────────── Market detail (see canViewMarketDetail) ───────────── */

export const SOURCE_LABELS: Record<string, string> = {
  "mesos.watch:listing": "Lowest listing",
  "mesos.watch": "7-day median",
  "mesos.watch:sales": "Sales median",
  manual: "Manual",
  mock: "Mock",
};

export type PriceDataRow = {
  day: string;
  price: number | null;
  source: string | null;
  volume: number | null;
  /** Equipment: that day's clean / scrolled sales. */
  cleanMedian: number | null;
  cleanSales: number | null;
  scrolledMedian: number | null;
  scrolledSales: number | null;
};

/** Every stored day for an item, newest first: the history price, where it came from, and the sales behind it. */
export async function getPriceData(itemId: number, server: Server, limit = 180): Promise<PriceDataRow[]> {
  const res = await db.execute<Record<string, unknown>>(sql`
    WITH d AS (
      SELECT day FROM item_price WHERE item_id = ${itemId} AND server = ${server}
      UNION SELECT day FROM sale_day WHERE item_id = ${itemId} AND server = ${server}
    )
    SELECT d.day::text AS day, p.price::float8 AS price, p.source, p.volume,
      c.median::float8 AS clean_median, c.sales AS clean_sales, s.median::float8 AS scrolled_median, s.sales AS scrolled_sales
    FROM d
    LEFT JOIN item_price p ON p.item_id = ${itemId} AND p.server = ${server} AND p.day = d.day
    LEFT JOIN sale_day c ON c.item_id = ${itemId} AND c.server = ${server} AND c.day = d.day AND c.grade = 'clean'
    LEFT JOIN sale_day s ON s.item_id = ${itemId} AND s.server = ${server} AND s.day = d.day AND s.grade = 'scrolled'
    ORDER BY d.day DESC
    LIMIT ${limit}
  `);
  const num = (v: unknown) => (v == null ? null : Number(v));
  return res.rows.map((r) => ({
    day: String(r.day),
    price: num(r.price),
    source: (r.source as string | null) ?? null,
    volume: num(r.volume),
    cleanMedian: num(r.clean_median),
    cleanSales: num(r.clean_sales),
    scrolledMedian: num(r.scrolled_median),
    scrolledSales: num(r.scrolled_sales),
  }));
}

/** Stats a roll search can filter on (mesos.watch keys), plus slots left. */
export const ROLL_FILTER_KEYS = [...ROLL_STATS.map(([k]) => k), "slots"];

export type RollFilter = { min: Record<string, number>; max: Record<string, number> };

/** Parse ?min_watk=60&max_slots=7 style params into a filter, keeping only `keys` (see priceStatsFor) when given. */
export function parseRollFilter(params: Record<string, string | string[] | undefined>, keys?: string[] | null): RollFilter {
  const f: RollFilter = { min: {}, max: {} };
  for (const k of keys ?? ROLL_FILTER_KEYS) {
    for (const bound of ["min", "max"] as const) {
      const raw = params[`${bound}_${k}`];
      const v = Number(Array.isArray(raw) ? raw[0] : raw);
      if (raw != null && raw !== "" && Number.isFinite(v)) f[bound][k] = v;
    }
  }
  return f;
}

export type RollDay = { day: string; sales: number; median: number; low: number; high: number };
export type RollMatch = { stats: Record<string, number>; grade: string; sales: number; median: number; lastDay: string };

/** Weighted median of per-group medians (weights = sales): a close stand-in for the median of the combined sales. */
export function weightedMedian(groups: { median: number; sales: number }[]): number {
  const sorted = [...groups].sort((a, b) => a.median - b.median);
  const total = sorted.reduce((s, g) => s + g.sales, 0);
  let acc = 0;
  for (const g of sorted) {
    acc += g.sales;
    if (acc * 2 >= total) return g.median;
  }
  return sorted[sorted.length - 1]?.median ?? 0;
}

/**
 * Equipment sales matching a stat filter, over the last `days`: per day (sales,
 * median, low, high) and the matching copies overall. With `keys` (see
 * priceStatsFor), copies alike in those stats count as one copy.
 */
export async function searchRolls(itemId: number, server: Server, filter: RollFilter, { days = 90, keys = null }: { days?: number; keys?: string[] | null } = {}) {
  const conds = [sql`item_id = ${itemId}`, sql`server = ${server}`, sql`day >= current_date - ${days}::int`];
  for (const [k, v] of Object.entries(filter.min)) conds.push(sql`coalesce((stats ->> ${k})::int, 0) >= ${v}`);
  for (const [k, v] of Object.entries(filter.max)) conds.push(sql`coalesce((stats ->> ${k})::int, 0) <= ${v}`);
  const res = await db.execute<{ day: string; roll_key: string; stats: Record<string, number>; grade: string; sales: number; median: number; low: number; high: number }>(sql`
    SELECT day::text AS day, roll_key, stats, grade, sales, median::float8 AS median, low::float8 AS low, high::float8 AS high
    FROM sale_roll_day WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY day DESC
  `);
  const byDay = new Map<string, typeof res.rows>();
  const byRoll = new Map<string, typeof res.rows>();
  for (const r of res.rows) {
    byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
    const k = keys ? JSON.stringify(projectStats(r.stats, keys)) : r.roll_key;
    byRoll.set(k, [...(byRoll.get(k) ?? []), r]);
  }
  const daily: RollDay[] = [...byDay].map(([day, rows]) => ({
    day,
    sales: rows.reduce((s, r) => s + Number(r.sales), 0),
    median: weightedMedian(rows.map((r) => ({ median: Number(r.median), sales: Number(r.sales) }))),
    low: Math.min(...rows.map((r) => Number(r.low))),
    high: Math.max(...rows.map((r) => Number(r.high))),
  }));
  const matches: RollMatch[] = [...byRoll.values()]
    .map((rows) => ({
      stats: projectStats(rows[0].stats, keys) ?? {},
      grade: rows[0].grade,
      sales: rows.reduce((s, r) => s + Number(r.sales), 0),
      median: weightedMedian(rows.map((r) => ({ median: Number(r.median), sales: Number(r.sales) }))),
      lastDay: rows[0].day,
    }))
    .sort((a, b) => b.sales - a.sales)
    .slice(0, 20);
  return { daily, matches, totalSales: daily.reduce((s, d) => s + d.sales, 0) };
}
