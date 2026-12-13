import "server-only";
import { inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Server } from "@/lib/servers";
import { latestPrices } from "@/lib/portfolio";
import { shiftDay, todayUtc } from "@/lib/dates";
import { crateGameIds, releasedCrates } from "@/lib/crates";
import shop from "../../data/nx-shop.json";

/**
 * What NX buys in mesos. Cash Shop items with an NX price (data/nx-shop.json)
 * against their market price, and the Aurora Stamp shop: every Mystery Fashion
 * Crate reward can be exchanged for one stamp, so N stamps cost the N cheapest
 * crate rewards on the market.
 */
export type NxRow = {
  group: string;
  name: string;
  gameId: number;
  nx: number;
  itemId: number | null;
  iconUrl: string | null;
  price: number | null;
  updatedAt: number | null;
  /** Mesos per NX: what 1 NX is worth when spent on this item and sold. */
  perNx: number | null;
};

export type StampItem = {
  name: string;
  gameId: number;
  stamps: number;
  itemId: number | null;
  iconUrl: string | null;
  price: number | null;
  updatedAt: number | null;
};
export type StampReward = { gameId: number; itemId: number; name: string; iconUrl: string | null; price: number; updatedAt: number | null };

export type NxMarket = {
  rows: NxRow[];
  /** Median mesos-per-NX across priced Cash Shop items. */
  medianPerNx: number | null;
  stampItems: StampItem[];
  /** Crate rewards by market price, cheapest first (what stamps cost). */
  cheapestRewards: StampReward[];
  /** Sum of the n cheapest crate rewards, or null when fewer than n are priced. */
  stampCost: (n: number) => number | null;
  source: string;
  groups: string[];
};

function median(values: number[]): number | null {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}

export type RatioPoint = { day: string; perNx: number; items: number };

/**
 * NX:mesos per UTC day since the first priced day: the median mesos-per-NX over the
 * Cash Shop items, from each item's daily price history (item_price). An item with no
 * row on a day keeps its last known price, so the basket doesn't jump as items go
 * quiet. Today's point is replaced by the live median (`live`) when given.
 */
export async function nxRatioHistory(server: Server, live?: number | null): Promise<RatioPoint[]> {
  const nxOf = new Map(shop.nx.map((r) => [r.gameId, r.nx]));
  const res = await db.execute<{ game_id: number; day: string; price: number }>(sql`
    SELECT i.game_id, p.day::text AS day, p.price::float8 AS price
    FROM item_price p JOIN item i ON i.id = p.item_id
    WHERE p.server = ${server} AND i.game_id = ANY(${sql`ARRAY[${sql.join([...nxOf.keys()].map((id) => sql`${id}`), sql`, `)}]::int[]`})
    ORDER BY p.day
  `);
  const today = todayUtc();
  const rows = res.rows.filter((r) => r.day <= today);
  if (!rows.length) return [];
  const byDay = new Map<string, { gameId: number; price: number }[]>();
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), { gameId: Number(r.game_id), price: Number(r.price) }]);
  const last = new Map<number, number>();
  const out: RatioPoint[] = [];
  for (let day = rows[0].day; day <= today; day = shiftDay(day, 1)) {
    for (const r of byDay.get(day) ?? []) last.set(r.gameId, r.price);
    const m = median([...last].map(([g, p]) => p / nxOf.get(g)!));
    if (m != null) out.push({ day, perNx: m, items: last.size });
  }
  if (live != null) {
    const t = out.at(-1);
    if (t?.day === today) t.perNx = live;
    else out.push({ day: today, perNx: live, items: last.size });
  }
  return out;
}

export async function getNxMarket(server: Server): Promise<NxMarket> {
  const rewardIds = crateGameIds(releasedCrates());
  const gameIds = [...new Set([...shop.nx.map((r) => r.gameId), ...shop.stamps.map((s) => s.gameId), ...rewardIds])];
  const [catalog, prices] = await Promise.all([
    db
      .select({ id: schema.item.id, gameId: schema.item.gameId, name: schema.item.name, iconUrl: schema.item.iconUrl })
      .from(schema.item)
      .where(inArray(schema.item.gameId, gameIds)),
    latestPrices(server),
  ]);
  const byGameId = new Map(
    catalog.map((c) => [c.gameId!, { ...c, price: prices.get(c.id)?.price ?? null, updatedAt: prices.get(c.id)?.updatedAt ?? null }]),
  );

  const rows: NxRow[] = shop.nx.map((r) => {
    const it = byGameId.get(r.gameId);
    const price = it?.price ?? null;
    return {
      ...r,
      itemId: it?.id ?? null,
      iconUrl: it?.iconUrl ?? null,
      price,
      updatedAt: it?.updatedAt ?? null,
      perNx: price != null ? price / r.nx : null,
    };
  });
  const ratios = rows.map((r) => r.perNx).filter((v): v is number => v != null);
  const medianPerNx = median(ratios);

  const cheapestRewards = rewardIds
    .flatMap((gameId) => {
      const it = byGameId.get(gameId);
      return it && it.price != null
        ? [{ gameId, itemId: it.id, name: it.name, iconUrl: it.iconUrl, price: it.price, updatedAt: it.updatedAt }]
        : [];
    })
    .sort((a, b) => a.price - b.price);

  const stampItems: StampItem[] = shop.stamps.map((s) => {
    const it = byGameId.get(s.gameId);
    return { ...s, itemId: it?.id ?? null, iconUrl: it?.iconUrl ?? null, price: it?.price ?? null, updatedAt: it?.updatedAt ?? null };
  });

  return {
    rows,
    medianPerNx,
    stampItems,
    cheapestRewards,
    stampCost: (n) => (cheapestRewards.length >= n ? cheapestRewards.slice(0, n).reduce((s, r) => s + r.price, 0) : null),
    source: shop.source,
    groups: [...new Set(shop.nx.map((r) => r.group))],
  };
}

/** One item's current market price by game ID (e.g. a crate itself), or null. */
export async function marketPriceOf(server: Server, gameId: number) {
  const [it] = await db
    .select({ id: schema.item.id, feedStatus: schema.item.feedStatus })
    .from(schema.item)
    .where(inArray(schema.item.gameId, [gameId]));
  if (!it || it.feedStatus === "untradeable") return null;
  const p = (await latestPrices(server)).get(it.id);
  return p ? { itemId: it.id, price: p.price, updatedAt: p.updatedAt } : null;
}
