import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { RollSummary } from "@/db/schema";
import type { Server } from "@/lib/servers";
import { projectStats, weightedMedian } from "./price-stats";

export { ROLL_STATS, describeRoll, weightedMedian } from "./price-stats";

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

/** One stored day of one copy's sales (sale_roll_day): exact stats; one sale, or several alike that day. */
export type SaleLogRow = { day: string; stats: Record<string, number>; sales: number; median: number; low: number; high: number };

/** Equipment: every copy sold over the last `days`, newest first (at most `limit` rows). */
export async function getSaleLog(itemId: number, server: Server, { days = 90, limit = 5000 } = {}): Promise<SaleLogRow[]> {
  const res = await db.execute<{ day: string; stats: Record<string, number>; sales: number; median: number; low: number; high: number }>(sql`
    SELECT day::text AS day, stats, sales, median::float8 AS median, low::float8 AS low, high::float8 AS high
    FROM sale_roll_day
    WHERE item_id = ${itemId} AND server = ${server} AND day >= current_date - ${days}::int
    ORDER BY day DESC, median DESC
    LIMIT ${limit}
  `);
  return res.rows.map((r) => ({ day: r.day, stats: r.stats, sales: Number(r.sales), median: Number(r.median), low: Number(r.low), high: Number(r.high) }));
}
