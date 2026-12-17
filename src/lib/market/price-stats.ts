/**
 * The stats that set an equip's price, by catalog category (mesos.watch keys,
 * plus "slots" = slots left). For these categories other stats a copy shows
 * (an INT or LUK roll on a wand, say) don't move the price, so roll search
 * offers only these and copies are grouped by them alone: a Cromi with
 * M.ATT 85 · 7 slots is one copy whatever else it rolled, and its median
 * pools all of those sales.
 *
 * Categories not listed keep every stat.
 */
const PRICE_STATS: Record<string, string[]> = {
  Wand: ["matk", "slots"],
  Staff: ["matk", "crit_damage", "slots"],
};

/** The stats that matter for this category, or null when every stat does. */
export function priceStatsFor(category: string | null | undefined): string[] | null {
  return (category && PRICE_STATS[category]) || null;
}

/** A copy's stats cut down to `keys` (zeros dropped, slots always kept); unchanged when keys is null. */
export function projectStats(stats: Record<string, number> | null, keys: string[] | null): Record<string, number> | null {
  if (!keys || !stats) return stats;
  const out: Record<string, number> = {};
  for (const k of keys) if (k === "slots" || stats[k]) out[k] = stats[k] ?? 0;
  return out;
}
