import { fullMesos, mesos } from "@/lib/format";
import {
  describeRoll,
  ROLL_STATS,
  SOURCE_LABELS,
  type PriceDataRow,
  type RollDay,
  type RollFilter,
  type RollMatch,
  weightedMedian,
} from "@/lib/market/queries";

/** Equipment: a stat search over the item's sales, shown inside the price data table. */
export type RollSearchProps = {
  action: string;
  hidden: Record<string, string>;
  filter: RollFilter;
  /** The stats to offer (see priceStatsFor); the default set when null. */
  fields: string[] | null;
  searched: boolean;
  daily: RollDay[];
  matches: RollMatch[];
  totalSales: number;
};

/**
 * Market detail behind an item's price (see canViewMarketDetail): each stored
 * day's price, where it came from and the sales behind it. Equipment adds a stat
 * search: each day then also shows the sales of matching copies.
 */
export function PriceDataTable({ rows, gear, search }: { rows: PriceDataRow[]; gear: boolean; search?: RollSearchProps }) {
  const matching = search?.searched ? new Map(search.daily.map((d) => [d.day, d])) : null;
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">Price data</h2>
        <span className="text-xs text-[var(--muted)]">admin · {rows.length} day{rows.length === 1 ? "" : "s"}</span>
      </div>
      {search && <RollSearchForm {...search} />}
      {matching && (
        <p className="text-sm">
          {search!.totalSales === 0 ? (
            <span className="text-[var(--muted)]">No sales of matching copies in the last 90 days.</span>
          ) : (
            <>
              <span className="font-semibold">{search!.totalSales.toLocaleString()}</span> matching sales in the last 90 days
              <span className="text-[var(--muted)]"> · median {mesos(weightedMedian(search!.daily))}</span>
            </>
          )}
        </p>
      )}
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
                {matching && <th className="px-3 py-2 text-right font-semibold text-[var(--foreground)]">Matching</th>}
                {gear && <th className="px-3 py-2 text-right font-normal">Clean</th>}
                {gear && <th className="px-3 py-2 text-right font-normal">Scrolled</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((r) => {
                const m = matching?.get(r.day);
                return (
                  <tr key={r.day}>
                    <td className="px-3 py-1.5 tabular-nums">{r.day}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums" title={r.price != null ? fullMesos(r.price) : undefined}>
                      {mesos(r.price)}
                    </td>
                    <td className="px-3 py-1.5 text-[var(--muted)]">{r.source ? (SOURCE_LABELS[r.source] ?? r.source) : "—"}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{r.volume?.toLocaleString() ?? "—"}</td>
                    {matching && (
                      <td
                        className="px-3 py-1.5 text-right font-medium tabular-nums"
                        title={m ? `${mesos(m.low)} – ${mesos(m.high)}` : undefined}
                      >
                        {m ? (
                          <>
                            {mesos(m.median)} <span className="text-xs font-normal text-[var(--muted)]">({m.sales})</span>
                          </>
                        ) : (
                          <span className="font-normal text-[var(--muted)]">—</span>
                        )}
                      </td>
                    )}
                    {gear && <GradeCell median={r.cleanMedian} sales={r.cleanSales} />}
                    {gear && <GradeCell median={r.scrolledMedian} sales={r.scrolledSales} />}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-[var(--muted)]">
        Lowest listing: the median of the day&apos;s readings of the cheapest listing of any copy (volume = listings at the latest
        reading), the price source from Dec 9, 2026. 7-day median: mesos.watch&apos;s median over the past week (volume = sales that week), the day&apos;s last hourly
        reading. Sales median: the median of that day&apos;s sales (volume = those sales).{" "}
        {gear && "Clean = no upgrade slots used; equipment history uses clean copies."}
        {matching && " Matching: that day's sales of copies matching the search (hover for low – high)."}
      </p>
      {search?.searched && search.matches.length > 0 && <MatchingCopies matches={search.matches} />}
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

function RollSearchForm({ action, hidden, filter, fields, searched }: RollSearchProps) {
  const shown: [string, string][] = fields ? fields.map((k) => [k, FIELD_LABELS.get(k) ?? k]) : FILTER_FIELDS;
  return (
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
        <button className="btn-primary">Filter by stats</button>
        {searched && (
          <a href={`${action}?${new URLSearchParams(hidden)}`} className="btn-ghost">
            Clear
          </a>
        )}
      </div>
    </form>
  );
}

function MatchingCopies({ matches }: { matches: RollMatch[] }) {
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">Matching copies · last 90 days</h3>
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
  );
}
