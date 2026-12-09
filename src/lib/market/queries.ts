import "server-only";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Server } from "@/lib/servers";

export type MarketView = typeof schema.marketState.$inferSelect;

/** The market job's latest view of one item on one world, or null if it hasn't been read. */
export async function getMarketState(itemId: number, server: Server): Promise<MarketView | null> {
  const row = await db.query.marketState.findFirst({
    where: and(eq(schema.marketState.itemId, itemId), eq(schema.marketState.server, server)),
  });
  return row ?? null;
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
