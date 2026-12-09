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

export type BigSaleRow = {
  itemId: number;
  name: string;
  iconUrl: string | null;
  /** Highest price this copy sold for in the window. */
  price: number;
  /** Sales of this exact copy (same item, same stats) in the window. */
  sales: number;
  stats: Record<string, number> | null;
  grade: string;
  /** When the top sale happened (ms). */
  soldAt: number;
};

/**
 * The most expensive sales seen in the last 24 hours (per piece), one row per
 * distinct copy: identical copies (same item, same stats) are folded together, so a
 * run of the same sword shows once, while different rolls stay separate. Only sales
 * the job has read: items with a big sale this week are read at least daily.
 */
export async function getBigSales(server: Server, limit = 10): Promise<BigSaleRow[]> {
  const res = await db.execute<Record<string, unknown>>(sql`
    SELECT DISTINCT ON (b.item_id, b.stats) b.item_id, i.name, i.icon_url, b.unit_price::float8 AS price, b.stats, b.grade,
      (extract(epoch FROM b.sold_at) * 1000)::float8 AS sold_at,
      count(*) OVER (PARTITION BY b.item_id, b.stats)::int AS sales
    FROM big_sale b JOIN item i ON i.id = b.item_id
    WHERE b.server = ${server} AND b.sold_at > now() - interval '24 hours' AND NOT i.hidden
    ORDER BY b.item_id, b.stats, b.unit_price DESC, b.sold_at DESC
  `);
  return res.rows
    .map((r) => ({
      itemId: Number(r.item_id),
      name: String(r.name),
      iconUrl: (r.icon_url as string | null) ?? null,
      price: Number(r.price),
      sales: Number(r.sales),
      stats: (r.stats as Record<string, number> | null) ?? null,
      grade: String(r.grade),
      soldAt: Number(r.sold_at),
    }))
    .sort((a, b) => b.price - a.price || b.soldAt - a.soldAt)
    .slice(0, limit);
}

export type EquipRow = {
  itemId: number;
  name: string;
  iconUrl: string | null;
  category: string | null;
  sales7d: number;
  clean: number | null;
  scrolled: number | null;
  /** When the sales behind clean/scrolled were last read (ms). */
  readAt: number | null;
};

/** The most traded equipment (with upgrade slots) this week, with recent clean and scrolled sale medians. */
export async function getEquipMarket(server: Server, limit = 10): Promise<EquipRow[]> {
  const res = await db.execute<Record<string, unknown>>(sql`
    SELECT i.id AS item_id, i.name, i.icon_url, i.category, m.sales_7d, m.recent_price::float8 AS clean,
      m.recent_scrolled::float8 AS scrolled, (extract(epoch FROM m.last_sync_at) * 1000)::float8 AS read_at
    FROM market_state m JOIN item i ON i.id = m.item_id
    WHERE m.server = ${server} AND i.feed_status = 'active' AND NOT i.hidden AND i.tab = 'equip'
      AND coalesce((i.stats ->> 'tuc')::int, 0) > 0 AND (m.recent_price IS NOT NULL OR m.recent_scrolled IS NOT NULL)
    ORDER BY m.sales_7d DESC NULLS LAST, i.name
    LIMIT ${limit}
  `);
  return res.rows.map((r) => ({
    itemId: Number(r.item_id),
    name: String(r.name),
    iconUrl: (r.icon_url as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    sales7d: Number(r.sales_7d ?? 0),
    clean: r.clean == null ? null : Number(r.clean),
    scrolled: r.scrolled == null ? null : Number(r.scrolled),
    readAt: r.read_at == null ? null : Number(r.read_at),
  }));
}
