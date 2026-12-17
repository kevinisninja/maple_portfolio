import { fullMesos, mesos } from "@/lib/format";
import {
  describeRoll,
  ROLL_STATS,
  SOURCE_LABELS,
  type PriceDataRow,
  type RollDay,
  type RollFilter,
  type RollMatch,
} from "@/lib/market/queries";

/**
 * Market detail behind an item's price (see canViewMarketDetail): each stored
 * day's price, where it came from and the sales behind it.
 */
export function PriceDataTable({ rows, gear }: { rows: PriceDataRow[]; gear: boolean }) {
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
                {gear && <th className="px-3 py-2 text-right font-normal">Clean</th>}
                {gear && <th className="px-3 py-2 text-right font-normal">Scrolled</th>}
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
                  {gear && <GradeCell median={r.cleanMedian} sales={r.cleanSales} />}
                  {gear && <GradeCell median={r.scrolledMedian} sales={r.scrolledSales} />}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-[var(--muted)]">
        Lowest listing: the median of the day&apos;s readings of the cheapest listing (volume = listings at the latest
        reading), the price source from Dec 9, 2026. 7-day median: mesos.watch&apos;s median over the past week (volume = sales that week), the day&apos;s last hourly
        reading. Sales median: the median of that day&apos;s sales (volume = those sales). {gear && "Clean = no upgrade slots used; equipment history uses clean copies."}
      </p>
    </section>
  );
}

function GradeCell({ median, sales }: { median: number | null; sales: number | null }) {
  return (
    <td className="px-3 py-1.5 text-right tabular-nums">
      {median != null ? (
        <>
          {mesos(median)} <span className="text-xs text-[var(--muted)]">({sales})</span>
        </>
      ) : (
        <span className="text-[var(--muted)]">—</span>
      )}
    </td>
  );
}

const FILTER_FIELDS: [string, string][] = [...ROLL_STATS.slice(0, 12), ["slots", "Slots left"]];
const FIELD_LABELS = new Map<string, string>([...ROLL_STATS, ["slots", "Slots left"]]);

/** Equipment: sales history of copies matching a stat filter (GET form on the item page). */
export function RollSearch({
  action,
  hidden,
  filter,
  daily,
  matches,
  totalSales,
  searched,
  fields,
}: {
  /** The stats to offer (see priceStatsFor); the default set when null. */
  fields?: string[] | null;
  action: string;
  hidden: Record<string, string>;
  filter: RollFilter;
  daily: RollDay[];
  matches: RollMatch[];
  totalSales: number;
  searched: boolean;
}) {
  const shown: [string, string][] = fields ? fields.map((k) => [k, FIELD_LABELS.get(k) ?? k]) : FILTER_FIELDS;
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">Search sales by stats</h2>
        <span className="text-xs text-[var(--muted)]">admin · last 90 days</span>
      </div>
      <form action={action} className="card space-y-3 p-3">
        {Object.entries(hidden).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {shown.map(([k, label]) => (
            <label key={k} className="text-xs">
              <span className="text-[var(--muted)]">{label}</span>
              <span className="mt-0.5 flex gap-1">
                <input name={`min_${k}`} defaultValue={filter.min[k] ?? ""} inputMode="numeric" placeholder="min" className="input w-full px-2 py-1 text-sm" />
                <input name={`max_${k}`} defaultValue={filter.max[k] ?? ""} inputMode="numeric" placeholder="max" className="input w-full px-2 py-1 text-sm" />
              </span>
            </label>
          ))}
        </div>
        {fields && (
          <p className="text-xs text-[var(--muted)]">
            Only {shown.map(([, l]) => l).join(", ")} set this item&apos;s price: copies alike in those count as one, whatever else they rolled.
          </p>
        )}
        <div className="flex gap-2">
          <button className="btn-primary">Search</button>
          {searched && (
            <a href={`${action}?${new URLSearchParams(hidden)}`} className="btn-ghost">
              Clear
            </a>
          )}
        </div>
      </form>

      {searched &&
        (totalSales === 0 ? (
          <p className="text-sm text-[var(--muted)]">No stored sales match.</p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <h3 className="mb-1 text-sm font-semibold">By day · {totalSales.toLocaleString()} sales</h3>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-[var(--muted)]">
                  <tr>
                    <th className="py-1 font-normal">Date</th>
                    <th className="py-1 text-right font-normal">Sales</th>
                    <th className="py-1 text-right font-normal">Median</th>
                    <th className="py-1 text-right font-normal">Low – high</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {daily.map((d) => (
                    <tr key={d.day}>
                      <td className="py-1 tabular-nums">{d.day}</td>
                      <td className="py-1 text-right tabular-nums">{d.sales}</td>
                      <td className="py-1 text-right tabular-nums">{mesos(d.median)}</td>
                      <td className="py-1 text-right text-xs text-[var(--muted)] tabular-nums">
                        {mesos(d.low)} – {mesos(d.high)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h3 className="mb-1 text-sm font-semibold">Matching copies</h3>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-[var(--muted)]">
                  <tr>
                    <th className="py-1 font-normal">Copy</th>
                    <th className="py-1 text-right font-normal">Sales</th>
                    <th className="py-1 text-right font-normal">Median</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {matches.map((m) => (
                    <tr key={JSON.stringify(m.stats)}>
                      <td className="py-1">
                        <span className={m.grade === "clean" ? "" : "text-[var(--accent)]"}>{describeRoll(m.stats)}</span>
                        <span className="ml-2 text-xs text-[var(--muted)]">{m.grade} · last {m.lastDay}</span>
                      </td>
                      <td className="py-1 text-right tabular-nums">{m.sales}</td>
                      <td className="py-1 text-right tabular-nums">{mesos(m.median)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
    </section>
  );
}
