"use client";

import { useMemo, useState } from "react";
import { fullMesos, mesos } from "@/lib/format";
import { describeRoll, ROLL_STATS, weightedMedian } from "@/lib/market/price-stats";
import type { SaleLogRow } from "@/lib/market/queries";
import type { LiveListings } from "@/lib/market/listings";

/** Default filter fields for equipment without a price-stat list (see priceStatsFor). */
const DEFAULT_FIELDS = [...ROLL_STATS.slice(0, 12).map(([k]) => k), "slots"];
const LABELS = new Map<string, string>([...ROLL_STATS, ["slots", "Slots left"]]);
const PAGE = 200;
const LISTED_ROWS = 15;

type Bounds = Record<string, { min: string; max: string }>;

function inBounds(stats: Record<string, number> | null, bounds: Bounds): boolean {
  for (const [k, { min, max }] of Object.entries(bounds)) {
    const v = stats?.[k] ?? 0;
    if (min !== "" && v < Number(min)) return false;
    if (max !== "" && v > Number(max)) return false;
  }
  return true;
}

function ago(unixS: number): string {
  const m = Math.max(0, Math.round((Date.now() / 1000 - unixS) / 60));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/**
 * Admin, equipment: every copy sold in the last 90 days with its exact stats, and
 * what's listed now, both filtered in the browser by min / max stats.
 */
export function GearSales({
  sales,
  live,
  fields,
}: {
  sales: SaleLogRow[];
  live?: LiveListings | { error: string };
  /** The stats to filter by (see priceStatsFor); the default set when null. */
  fields: string[] | null;
}) {
  const keys = fields ?? DEFAULT_FIELDS;
  const [bounds, setBounds] = useState<Bounds>(() => Object.fromEntries(keys.map((k) => [k, { min: "", max: "" }])));
  const [limit, setLimit] = useState(PAGE);
  const set = (k: string, side: "min" | "max", v: string) => {
    setBounds((b) => ({ ...b, [k]: { ...b[k], [side]: v.replace(/[^\d-]/g, "") } }));
    setLimit(PAGE);
  };
  const filtered = Object.values(bounds).some((b) => b.min !== "" || b.max !== "");

  const shown = useMemo(() => sales.filter((r) => inBounds(r.stats, bounds)), [sales, bounds]);
  const total = shown.reduce((s, r) => s + r.sales, 0);
  const listings = live && !("error" in live) ? live.listings.filter((l) => inBounds(l.stats, bounds)) : [];

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">Sales</h2>
        <span className="text-xs text-[var(--muted)]">admin · last 90 days</span>
      </div>

      <div className="card space-y-2 p-3">
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {keys.map((k) => (
            <label key={k} className="text-xs">
              <span className="text-[var(--muted)]">{LABELS.get(k) ?? k}</span>
              <span className="mt-0.5 flex gap-1">
                {(["min", "max"] as const).map((side) => (
                  <input
                    key={side}
                    value={bounds[k][side]}
                    onChange={(e) => set(k, side, e.target.value)}
                    inputMode="numeric"
                    placeholder={side}
                    aria-label={`${side} ${LABELS.get(k) ?? k}`}
                    className="input w-full px-2 py-1 text-sm"
                  />
                ))}
              </span>
            </label>
          ))}
        </div>
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>
            <span className="font-semibold">{total.toLocaleString()}</span> {filtered ? "matching " : ""}sale{total === 1 ? "" : "s"}
            {total > 0 && <span className="text-[var(--muted)]"> · median {mesos(weightedMedian(shown))}</span>}
          </span>
          {filtered && (
            <button
              type="button"
              className="text-xs text-[var(--accent)] hover:underline"
              onClick={() => setBounds(Object.fromEntries(keys.map((k) => [k, { min: "", max: "" }])))}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {live && (
        <div className="space-y-1">
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-semibold">Listed now</h3>
            {"error" in live ? (
              <span className="text-xs text-[var(--muted)]">unavailable ({live.error})</span>
            ) : (
              <span className="text-xs text-[var(--muted)]">
                {filtered ? `${listings.length} of ${live.listings.length}${live.truncated ? "+" : ""} match` : `${live.listings.length}${live.truncated ? "+" : ""} listings`}
                {" · "}cheapest first
              </span>
            )}
          </div>
          {!("error" in live) &&
            (listings.length === 0 ? (
              <p className="text-sm text-[var(--muted)]">{filtered ? "No listed copy matches." : "Nothing listed."}</p>
            ) : (
              <div className="max-h-72 overflow-y-auto rounded-lg border border-[var(--border)]">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-[var(--card)] text-left text-xs text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2 text-right font-normal">Price</th>
                      <th className="px-3 py-2 font-normal">Stats</th>
                      <th className="px-3 py-2 font-normal">Shop</th>
                      <th className="px-3 py-2 text-right font-normal">Listed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {listings.slice(0, LISTED_ROWS).map((l, i) => (
                      <tr key={`${l.shop_id}|${i}`}>
                        <td className="px-3 py-1.5 text-right font-medium tabular-nums" title={fullMesos(l.unit_price)}>
                          {mesos(l.unit_price)}
                        </td>
                        <td className="px-3 py-1.5">{describeRoll(l.stats)}</td>
                        <td className="px-3 py-1.5 text-xs text-[var(--muted)]">
                          Ch {l.channel} · FM{l.room} · {l.owner}
                        </td>
                        <td className="px-3 py-1.5 text-right text-xs text-[var(--muted)] tabular-nums">{ago(l.listed_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          {!("error" in live) && live.truncated && (
            <p className="text-xs text-[var(--muted)]">Only the cheapest 150 listings are read.</p>
          )}
        </div>
      )}

      <div className="space-y-1">
        <h3 className="text-sm font-semibold">Sold</h3>
        {shown.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{filtered ? "No sales match." : "No sales stored yet."}</p>
        ) : (
          <div className="max-h-[32rem] overflow-y-auto rounded-lg border border-[var(--border)]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-[var(--card)] text-left text-xs text-[var(--muted)]">
                <tr>
                  <th className="px-3 py-2 font-normal">Date (UTC)</th>
                  <th className="px-3 py-2 font-normal">Stats</th>
                  <th className="px-3 py-2 text-right font-normal">Price</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {shown.slice(0, limit).map((r, i) => (
                  <tr key={`${r.day}|${i}`}>
                    <td className="px-3 py-1.5 tabular-nums">{r.day}</td>
                    <td className="px-3 py-1.5">{describeRoll(r.stats)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums" title={fullMesos(r.median)}>
                      {r.sales > 1 ? (
                        <>
                          <span className="text-xs text-[var(--muted)]">{r.sales} sold · </span>
                          {mesos(r.median)}
                          <span className="block text-xs text-[var(--muted)]">
                            {mesos(r.low)} – {mesos(r.high)}
                          </span>
                        </>
                      ) : (
                        mesos(r.median)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {shown.length > limit && (
          <button type="button" className="text-xs text-[var(--accent)] hover:underline" onClick={() => setLimit((n) => n + PAGE)}>
            Show more ({(shown.length - limit).toLocaleString()} left)
          </button>
        )}
        <p className="text-xs text-[var(--muted)]">
          Sales are stored per day and copy: identical copies sold the same day share a row (count, median, low – high).
        </p>
      </div>
    </section>
  );
}
