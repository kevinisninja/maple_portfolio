import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { Server } from "@/lib/servers";

/**
 * Home-page market widgets. Changes compare the current price with the hourly
 * reading from about 24 hours ago (the same measure: the lowest listing, outliers
 * excluded), so they need a day of readings before they show anything.
 */
export type MoverRow = {
  itemId: number;
  name: string;
  iconUrl: string | null;
  category: string | null;
  price: number;
  prev: number | null;
  /** Percent change over ~24h; null without a reading that old. */
  change: number | null;
  sales7d: number;
  updatedAt: number | null;
};

/** Ignore thin markets: a couple of sales can move these by hundreds of percent. */
const MIN_SALES_7D = 20;
const MIN_PRICE = 1_000;

function rows(r: Record<string, unknown>[]): MoverRow[] {
  return r.map((x) => {
    const price = Number(x.price);
    const prev = x.prev == null ? null : Number(x.prev);
    return {
      itemId: Number(x.item_id),
      name: String(x.name),
      iconUrl: (x.icon_url as string | null) ?? null,
      category: (x.category as string | null) ?? null,
      price,
      prev,
      change: prev ? ((price - prev) / prev) * 100 : null,
      sales7d: Number(x.sales_7d ?? 0),
      updatedAt: x.updated_at == null ? null : Number(x.updated_at),
    };
  });
}

/** The reading closest to 24h ago, but at least 20h old. */
const dayAgo = (server: Server) => sql`
  SELECT DISTINCT ON (item_id) item_id, price FROM market_reading
  WHERE server = ${server} AND price IS NOT NULL
    AND at <= now() - interval '20 hours' AND at >= now() - interval '30 hours'
  ORDER BY item_id, at DESC
`;

/** Top gainers and losers over ~24 hours among actively traded items. */
export async function getMovers(server: Server, limit = 8): Promise<{ gainers: MoverRow[]; losers: MoverRow[]; ready: boolean }> {
  const res = await db.execute<Record<string, unknown>>(sql`
    WITH ago AS (${dayAgo(server)})
    SELECT i.id AS item_id, i.name, i.icon_url, i.category, m.current_price::float8 AS price, a.price::float8 AS prev,
      m.sales_7d, (extract(epoch FROM m.reading_at) * 1000)::float8 AS updated_at
    FROM market_state m
    JOIN ago a ON a.item_id = m.item_id
    JOIN item i ON i.id = m.item_id
    WHERE m.server = ${server} AND m.current_price IS NOT NULL AND i.feed_status = 'active' AND NOT i.hidden
      AND coalesce(m.sales_7d, 0) >= ${MIN_SALES_7D} AND a.price >= ${MIN_PRICE} AND m.current_price <> a.price
  `);
  const all = rows(res.rows).filter((r) => r.change != null);
  const byChange = [...all].sort((a, b) => b.change! - a.change!);
  return {
    gainers: byChange.filter((r) => r.change! > 0).slice(0, limit),
    losers: byChange.filter((r) => r.change! < 0).reverse().slice(0, limit),
    ready: all.length > 0,
  };
}

/** The most traded equipment scrolls this week, with their current price and 24h change. */
export async function getScrollMarket(server: Server, limit = 10): Promise<MoverRow[]> {
  const res = await db.execute<Record<string, unknown>>(sql`
    WITH ago AS (${dayAgo(server)})
    SELECT i.id AS item_id, i.name, i.icon_url, i.category, m.current_price::float8 AS price, a.price::float8 AS prev,
      m.sales_7d, (extract(epoch FROM m.reading_at) * 1000)::float8 AS updated_at
    FROM market_state m
    JOIN item i ON i.id = m.item_id
    LEFT JOIN ago a ON a.item_id = m.item_id
    WHERE m.server = ${server} AND m.current_price IS NOT NULL AND i.feed_status = 'active' AND NOT i.hidden
      AND i.category = 'Equipment Scroll'
    ORDER BY m.sales_7d DESC NULLS LAST, i.name
    LIMIT ${limit}
  `);
  return rows(res.rows);
}
