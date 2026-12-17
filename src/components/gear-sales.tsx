"use client";

import { useMemo, useState } from "react";
import { fullMesos, mesos } from "@/lib/format";
import { describeRoll, ROLL_STATS, weightedMedian } from "@/lib/market/price-stats";
import type { SaleLogRow } from "@/lib/market/queries";
import type { LiveListings } from "@/lib/market/listings";

const LABELS = new Map<string, string>([...ROLL_STATS, ["slots", "Slots"]]);
const STAT_ORDER = [...ROLL_STATS.map(([k]) => k), "slots"];
const PAGE = 200;

type Stats = Record<string, number> | null;
type Mins = Record<string, string>;

/** Every typed minimum is met (a missing stat is 0). */
function meets(stats: Stats, mins: Mins): boolean {
  for (const [k, v] of Object.entries(mins)) if (v !== "" && (stats?.[k] ?? 0) < Number(v)) return false;
  return true;
}

/** The stats not given their own column, e.g. "INT 2 · LUK 1". */
function others(stats: Stats, cols: string[]): string {
  if (!stats) return "";
  const rest = Object.fromEntries(Object.entries(stats).filter(([k]) => !cols.includes(k) && k !== "slots"));
  if (!Object.keys(rest).length) return "";
  return describeRoll(rest).split(" · ").slice(0, -1).join(" · ");
}

function ago(unixS: number): string {
  const m = Math.max(0, Math.round((Date.now() / 1000 - unixS) / 60));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/**
 * Admin, equipment: two tabs, what's listed now and the last 90 days of sales,
 * each copy with its stats. Typing a number in a stat column's header keeps only
 * copies with at least that much (filtered in the browser; both tabs share it).
 */
export function GearSales({
  sales,
  live,
  fields,
}: {
  sales: SaleLogRow[];
  live?: LiveListings | { error: string };
  /** The stats that get columns (see priceStatsFor), if some copy has them; null = every stat these copies show. */
  fields: string[] | null;
}) {
  const listings = useMemo(() => (live && !("error" in live) ? live.listings : []), [live]);
  // Columns: the item's price stats, or every stat its copies show; either way only stats some copy has (slots always).
  const cols = useMemo(() => {
    const seen = new Set<string>(["slots"]);
    for (const r of sales) for (const [k, v] of Object.entries(r.stats ?? {})) if (v) seen.add(k);
    for (const l of listings) for (const [k, v] of Object.entries(l.stats ?? {})) if (v) seen.add(k);
    return (fields ?? STAT_ORDER).filter((k) => seen.has(k));
  }, [fields, sales, listings]);
  const hasOthers = useMemo(
    () => [...sales.map((r) => r.stats), ...listings.map((l) => l.stats)].some((s) => others(s, cols)),
    [sales, listings, cols],
  );

  const [tab, setTab] = useState<"listed" | "sold">(live ? "listed" : "sold");
  const [mins, setMins] = useState<Mins>({});
  const [limit, setLimit] = useState(PAGE);
  const filtered = Object.values(mins).some((v) => v !== "");

  const sold = useMemo(() => sales.filter((r) => meets(r.stats, mins)), [sales, mins]);
  const listed = listings.filter((l) => meets(l.stats, mins));
  const soldCount = sold.reduce((s, r) => s + r.sales, 0);

  const statHeaders = cols.map((k) => (
    <th key={k} className="px-2 py-1.5 text-right font-normal">
      <input
        value={mins[k] ?? ""}
        onChange={(e) => {
          setMins((m) => ({ ...m, [k]: e.target.value.replace(/[^\d]/g, "") }));
          setLimit(PAGE);
        }}
        inputMode="numeric"
        placeholder={LABELS.get(k) ?? k}
        aria-label={`Minimum ${LABELS.get(k) ?? k}`}
        title={`At least this ${LABELS.get(k) ?? k}`}
        className={`input w-20 px-2 py-1 text-right text-xs ${mins[k] ? "border-[var(--accent)]" : ""}`}
      />
    </th>
  ));
  const statCells = (stats: Stats) => (
    <>
      {cols.map((k) => (
        <td key={k} className="px-2 py-1.5 text-right tabular-nums">
          {stats?.[k] ? stats[k] : k === "slots" ? 0 : <span className="text-[var(--muted)]">—</span>}
        </td>
      ))}
      {hasOthers && <td className="truncate px-2 py-1.5 text-xs text-[var(--muted)]">{others(stats, cols)}</td>}
    </>
  );

  const span = cols.length + (hasOthers ? 4 : 3);

  const tabBtn = (key: "listed" | "sold", label: string, count: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === key}
      onClick={() => setTab(key)}
      className={`flex-1 border-b-2 px-4 py-3 text-center font-semibold transition-colors ${
        tab === key
          ? "border-[var(--accent)] text-[var(--foreground)]"
          : "border-transparent text-[var(--muted)] hover:bg-[var(--background)] hover:text-[var(--foreground)]"
      }`}
    >
      {label} <span className="ml-1 text-xs font-normal text-[var(--muted)]">{count}</span>
    </button>
  );

  return (
    <section className="space-y-2">
      <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)]">
        <div role="tablist" className="flex border-b border-[var(--border)]">
          {live && tabBtn("listed", "Listed now", "error" in live ? "" : `${listed.length}${!filtered && live.truncated ? "+" : ""}`)}
          {tabBtn("sold", "Sales history", soldCount.toLocaleString())}
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-xs text-[var(--muted)]">
          <span>
            {tab === "sold" && soldCount > 0 && (
              <>
                <span className="font-semibold text-[var(--foreground)]">median {mesos(weightedMedian(sold))}</span> ·{" "}
              </>
            )}
            {tab === "sold" ? "last 90 days" : "cheapest first"} · admin
          </span>
          {filtered && (
            <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => setMins({})}>
              Clear filters
            </button>
          )}
        </div>
        <div className="max-h-[44rem] overflow-auto">
        <table className="w-full min-w-[40rem] table-fixed text-sm">
          <colgroup>
            <col className="w-28" />
            {cols.map((k) => (
              <col key={k} className="w-24" />
            ))}
            {hasOthers && <col />}
            <col />
            <col className="w-28" />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-[var(--card)] text-left text-xs text-[var(--muted)]">
            <tr>
              <th className="px-3 py-1.5 text-right font-normal">Price</th>
              {statHeaders}
              {hasOthers && <th className="px-2 py-1.5 font-normal">Other stats</th>}
              <th className="px-3 py-1.5 font-normal">{tab === "listed" ? "Shop" : "Sold"}</th>
              <th className="px-3 py-1.5 text-right font-normal">{tab === "listed" ? "Listed" : "Date (UTC)"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {tab === "listed" &&
              (live && "error" in live ? (
                <Empty cols={span}>Listings unavailable ({live.error}).</Empty>
              ) : listed.length === 0 ? (
                <Empty cols={span}>{filtered ? "No listed copy matches." : "Nothing listed."}</Empty>
              ) : (
                listed.map((l, i) => (
                  <tr key={`${l.shop_id}|${i}`}>
                    <td className="px-3 py-1.5 text-right font-medium tabular-nums" title={fullMesos(l.unit_price)}>
                      {mesos(l.unit_price)}
                    </td>
                    {statCells(l.stats)}
                    <td className="truncate px-3 py-1.5 text-xs text-[var(--muted)]">
                      Ch {l.channel} · FM{l.room} · {l.owner}
                    </td>
                    <td className="px-3 py-1.5 text-right text-xs text-[var(--muted)] tabular-nums">{ago(l.listed_at)}</td>
                  </tr>
                ))
              ))}
            {tab === "sold" &&
              (sold.length === 0 ? (
                <Empty cols={span}>{filtered ? "No sales match." : "No sales stored yet."}</Empty>
              ) : (
                sold.slice(0, limit).map((r, i) => (
                  <tr key={`${r.day}|${i}`}>
                    <td className="px-3 py-1.5 text-right font-medium tabular-nums" title={fullMesos(r.median)}>
                      {mesos(r.median)}
                    </td>
                    {statCells(r.stats)}
                    <td className="truncate px-3 py-1.5 text-xs text-[var(--muted)]">
                      {r.sales > 1 ? `${r.sales} copies · ${mesos(r.low)} – ${mesos(r.high)}` : "1"}
                    </td>
                    <td className="px-3 py-1.5 text-right text-xs text-[var(--muted)] tabular-nums">{r.day}</td>
                  </tr>
                ))
              ))}
          </tbody>
        </table>
        </div>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-[var(--muted)]">
        <span>
          Type in a stat&apos;s box to keep copies with at least that much.
          {tab === "sold" && " Identical copies sold the same day share a row: price is their median, Sold gives how many and the range."}
          {tab === "listed" && live && !("error" in live) && live.truncated && " Only the cheapest 150 listings are read."}
        </span>
        {tab === "sold" && sold.length > limit && (
          <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => setLimit((n) => n + PAGE)}>
            Show more ({(sold.length - limit).toLocaleString()} left)
          </button>
        )}
      </div>
    </section>
  );
}

function Empty({ cols, children }: { cols: number; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-3 py-4 text-center text-sm text-[var(--muted)]">
        {children}
      </td>
    </tr>
  );
}
