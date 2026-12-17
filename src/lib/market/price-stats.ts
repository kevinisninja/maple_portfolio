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
