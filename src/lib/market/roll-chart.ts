import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { Server } from "@/lib/servers";
import { weightedMedian } from "./queries";

/**
 * Equipment price-by-roll charts, from sale_roll_day (daily per-copy sales).
 *
 * Clean copies (no slots used) differ only in their random stat roll, so the
 * clean chart buckets them by how far the item's key stat rolled from its base
 * (−5 … +5). Scrolled copies are grouped by slots left, each with its own chart
 * of the key stat relative to base (e.g. ATT 41 on a base-29 item is +12).
 */
export const CHART_DAYS = 30;
const CLEAN_RANGE = 5;
/** "+12", "0", "−2": a value relative to the item's base. */
const delta = (d: number) => (d > 0 ? `+${d}` : d < 0 ? `−${-d}` : "0");

/** Scrolled values beyond this many distinct bars are grouped into ranges. */
const MAX_SCROLLED_BARS = 14;

export type RollBar = { label: string; sales: number; median: number | null; low: number | null; high: number | null };
export type EquipChart = {
  itemId: number;
  tuc: number;
  stat: { key: string; label: string; base: number };
  clean: RollBar[];
  cleanSales: number;
  /** One chart per slots-left value that has sales, most slots first. */
  scrolled: { slots: number; sales: number; bars: RollBar[] }[];
};

/** The stat a copy is judged by: attack for weapons, main stats (else defense) for armor. Catalog keys → mesos.watch keys. */
function keyStat(base: Record<string, number>): { key: string; label: string; base: number } {
  const b = (k: string) => base[k] ?? 0;
  if (b("incMAD") > b("incWAT")) return { key: "matk", label: "M.ATT", base: b("incMAD") };
  if (b("incWAT") > 0) return { key: "watk", label: "ATT", base: b("incWAT") };
  const main = b("incSTR") + b("incDEX") + b("incINT") + b("incLUK");
  if (main > 0) return { key: "allstat", label: "STR+DEX+INT+LUK", base: main };
  if (b("incPDD") > 0) return { key: "wdef", label: "W.DEF", base: b("incPDD") };
  if (b("incMDD") > 0) return { key: "mdef", label: "M.DEF", base: b("incMDD") };
  return { key: "watk", label: "ATT", base: 0 };
}

function valueOf(stats: Record<string, number>, key: string): number {
  if (key === "allstat") return (stats.str ?? 0) + (stats.dex ?? 0) + (stats.int ?? 0) + (stats.luk ?? 0);
  return stats[key] ?? 0;
}

type Row = { item_id: number; stats: Record<string, number>; sales: number; median: number; low: number; high: number };

function bar(label: string, rows: Row[]): RollBar {
  if (!rows.length) return { label, sales: 0, median: null, low: null, high: null };
  return {
    label,
    sales: rows.reduce((s, r) => s + r.sales, 0),
    median: weightedMedian(rows.map((r) => ({ median: r.median, sales: r.sales }))),
    low: Math.min(...rows.map((r) => r.low)),
    high: Math.max(...rows.map((r) => r.high)),
  };
}

function build(itemId: number, base: Record<string, number>, rows: Row[]): EquipChart {
  const tuc = base.tuc ?? 0;
  const stat = keyStat(base);
  const clean = rows.filter((r) => (r.stats.slots ?? 0) >= tuc);
  const devs = new Map<number, Row[]>();
  for (const r of clean) {
    const d = Math.max(-CLEAN_RANGE, Math.min(CLEAN_RANGE, valueOf(r.stats, stat.key) - stat.base));
    devs.set(d, [...(devs.get(d) ?? []), r]);
  }
  const cleanBars: RollBar[] = [];
  for (let d = -CLEAN_RANGE; d <= CLEAN_RANGE; d++) {
    const label = d === -CLEAN_RANGE ? `≤−${CLEAN_RANGE}` : d === CLEAN_RANGE ? `+${CLEAN_RANGE}+` : d > 0 ? `+${d}` : d < 0 ? `−${-d}` : "0";
    cleanBars.push(bar(label, devs.get(d) ?? []));
  }

  const bySlots = new Map<number, Row[]>();
  for (const r of rows) {
    const s = r.stats.slots ?? 0;
    bySlots.set(s, [...(bySlots.get(s) ?? []), r]);
  }
  const scrolled = [...bySlots]
    .sort(([a], [b]) => b - a)
    .map(([slots, group]) => {
      const values = [...new Set(group.map((r) => valueOf(r.stats, stat.key)))].sort((a, b) => a - b);
      let bars: RollBar[];
      if (values.length <= MAX_SCROLLED_BARS) {
        bars = values.map((v) => bar(delta(v - stat.base), group.filter((r) => valueOf(r.stats, stat.key) === v)));
      } else {
        // Too many distinct values: equal-width ranges.
        const lo = values[0];
        const width = Math.ceil((values[values.length - 1] - lo + 1) / MAX_SCROLLED_BARS);
        bars = Array.from({ length: MAX_SCROLLED_BARS }, (_, i) => {
          const a = lo + i * width;
          const b = a + width - 1;
          return bar(width === 1 ? delta(a - stat.base) : `${delta(a - stat.base)}…${delta(b - stat.base)}`, group.filter((r) => {
            const v = valueOf(r.stats, stat.key);
            return v >= a && v <= b;
          }));
        }).filter((x, i, all) => x.sales > 0 || (i > 0 && i < all.length - 1));
      }
      return { slots, sales: group.reduce((s, r) => s + r.sales, 0), bars };
    });

  return { itemId, tuc, stat, clean: cleanBars, cleanSales: clean.reduce((s, r) => s + r.sales, 0), scrolled };
}

/** Charts for these equipment items on one world (items without slots or sales are left out). */
export async function getEquipCharts(server: Server, itemIds: number[]): Promise<Map<number, EquipChart>> {
  const out = new Map<number, EquipChart>();
  if (!itemIds.length) return out;
  const ids = sql`ARRAY[${sql.join(itemIds.map((i) => sql`${i}`), sql`, `)}]::int[]`;
  const [items, rows] = await Promise.all([
    db.execute<{ id: number; stats: Record<string, number> | null }>(sql`SELECT id, stats FROM item WHERE id = ANY(${ids})`),
    db.execute<Row>(sql`
      SELECT item_id, stats, sales, median::float8 AS median, low::float8 AS low, high::float8 AS high
      FROM sale_roll_day
      WHERE server = ${server} AND item_id = ANY(${ids}) AND day >= current_date - ${CHART_DAYS}::int
    `),
  ]);
  const byItem = new Map<number, Row[]>();
  for (const r of rows.rows) {
    const row = { ...r, item_id: Number(r.item_id), sales: Number(r.sales), median: Number(r.median), low: Number(r.low), high: Number(r.high) };
    byItem.set(row.item_id, [...(byItem.get(row.item_id) ?? []), row]);
  }
  for (const it of items.rows) {
    const base = it.stats ?? {};
    const group = byItem.get(Number(it.id));
    if ((base.tuc ?? 0) > 0 && group?.length) out.set(Number(it.id), build(Number(it.id), base, group));
  }
  return out;
}
