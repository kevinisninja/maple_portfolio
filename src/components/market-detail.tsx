import { fullMesos, mesos } from "@/lib/format";
import { SOURCE_LABELS, type PriceDataRow } from "@/lib/market/queries";

/**
 * Market detail behind an item's price (see canViewMarketDetail): each stored
 * day's price, where it came from and the sales behind it. Equipment shows its
 * sales with stats instead (GearSales).
 */
export function PriceDataTable({ rows }: { rows: PriceDataRow[] }) {
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">Price data</h2>
        <span className="text-xs text-[var(--muted)]">admin · {rows.length} day{rows.length === 1 ? "" : "s"}</span>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No stored days yet.</p>
      ) : (
        <div className="max-h-96 overflow-y-auto rounded-lg border border-[var(--border)]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-[var(--card)] text-left text-xs text-[var(--muted)]">
              <tr>
                <th className="px-3 py-2 font-normal">Date (UTC)</th>
                <th className="px-3 py-2 text-right font-normal">Price</th>
                <th className="px-3 py-2 font-normal">Source</th>
                <th className="px-3 py-2 text-right font-normal">Volume</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((r) => (
                <tr key={r.day}>
                  <td className="px-3 py-1.5 tabular-nums">{r.day}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums" title={r.price != null ? fullMesos(r.price) : undefined}>
                    {mesos(r.price)}
                  </td>
                  <td className="px-3 py-1.5 text-[var(--muted)]">{r.source ? (SOURCE_LABELS[r.source] ?? r.source) : "—"}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{r.volume?.toLocaleString() ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-[var(--muted)]">
        Lowest listing: the median of the day&apos;s readings of the cheapest listing (volume = listings at the latest
        reading), the price source from Dec 9, 2026. 7-day median: mesos.watch&apos;s median over the past week (volume = sales that week), the day&apos;s last hourly
        reading. Sales median: the median of that day&apos;s sales (volume = those sales).
      </p>
    </section>
  );
}
