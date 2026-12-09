import "server-only";
import { inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Server } from "@/lib/servers";
import { latestPrices } from "@/lib/portfolio";
import { CRATES } from "@/lib/crates";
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

export async function getNxMarket(server: Server): Promise<NxMarket> {
  const rewardIds = [...new Set(CRATES.flatMap((c) => c.items.map((i) => i.gameId)).filter((id): id is number => id != null))];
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
  const ratios = rows.map((r) => r.perNx).filter((v): v is number => v != null).sort((a, b) => a - b);
  const medianPerNx = ratios.length
    ? ratios.length % 2
      ? ratios[ratios.length >> 1]
      : (ratios[ratios.length / 2 - 1] + ratios[ratios.length / 2]) / 2
    : null;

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
