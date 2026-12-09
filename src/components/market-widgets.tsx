import Link from "next/link";
import { fullMesos, mesos } from "@/lib/format";
import type { MoverRow } from "@/lib/market/movers";
import { Change } from "./change";
import { ItemIcon } from "./item-icon";
import { Updated } from "./updated";

/** A compact list of items with their price and ~24h change (home page). */
function MoverList({ rows, qs, showSales = false }: { rows: MoverRow[]; qs: string; showSales?: boolean }) {
  return (
    <ul className="divide-y divide-[var(--border)]">
      {rows.map((r) => (
        <li key={r.itemId}>
          <Link href={`/items/${r.itemId}${qs}`} className="flex items-center gap-3 py-2 hover:bg-[var(--background)]">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--background)]">
              <ItemIcon src={r.iconUrl} size={28} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{r.name}</span>
              <span className="block truncate text-xs text-[var(--muted)]">
                {showSales ? `${r.sales7d.toLocaleString()} sold this week` : r.category}
              </span>
            </span>
            <span className="shrink-0 text-right text-sm tabular-nums">
              <span className="block font-medium" title={fullMesos(r.price)}>
                {mesos(r.price)}
              </span>
              <span className="block text-xs">
                {r.prev != null ? <Change cur={r.price} prev={r.prev} showAbs={false} /> : <Updated at={r.updatedAt} />}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function MoversWidget({
  gainers,
  losers,
  ready,
  qs,
}: {
  gainers: MoverRow[];
  losers: MoverRow[];
  ready: boolean;
  qs: string;
}) {
  return (
    <section className="grid gap-4 md:grid-cols-2">
      {(
        [
          ["Top gainers · 24h", gainers],
          ["Top losers · 24h", losers],
        ] as const
      ).map(([title, rows]) => (
        <div key={title} className="card">
          <h2 className="mb-1 font-semibold">{title}</h2>
          {rows.length ? (
            <MoverList rows={rows} qs={qs} />
          ) : (
            <p className="py-4 text-sm text-[var(--muted)]">
              {ready ? "No moves this direction right now." : "Fills in once there's a day of hourly price readings."}
            </p>
          )}
        </div>
      ))}
      <p className="text-xs text-[var(--muted)] md:col-span-2">
        Current lowest listing vs. ~24 hours ago, for items with at least 20 sales this week.
      </p>
    </section>
  );
}

export function ScrollMarketWidget({ rows, qs }: { rows: MoverRow[]; qs: string }) {
  return (
    <section className="card">
      <div className="mb-1 flex items-baseline justify-between">
        <h2 className="font-semibold">Scroll market</h2>
        <Link href={`/items?tab=use&category=Equipment+Scroll${qs ? `&${qs.slice(1)}` : ""}`} className="text-sm text-[var(--accent)] hover:underline">
          All scrolls →
        </Link>
      </div>
      {rows.length ? (
        <MoverList rows={rows} qs={qs} showSales />
      ) : (
        <p className="py-4 text-sm text-[var(--muted)]">No scroll prices yet.</p>
      )}
      <p className="mt-1 text-xs text-[var(--muted)]">Most traded scrolls this week.</p>
    </section>
  );
}
