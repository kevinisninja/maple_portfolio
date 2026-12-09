import Link from "next/link";
import { fullMesos, mesos } from "@/lib/format";
import { TOP_GEAR_LEVEL, type BigSaleRow, type EquipRow, type MoverRow } from "@/lib/market/movers";
import { describeRoll } from "@/lib/market/queries";
import type { EquipChart } from "@/lib/market/roll-chart";
import { EquipPriceChart } from "./equip-price-chart";
import { Change } from "./change";
import { ItemIcon } from "./item-icon";
import { Updated } from "./updated";

/** "171 listed · +12 in 24h": listings now and their change from the reading ~24h ago. */
export function ListingsNote({ now, prev }: { now: number | null; prev: number | null }) {
  if (now == null) return <>No listings read</>;
  const diff = prev == null ? null : now - prev;
  return (
    <>
      {now.toLocaleString()} listed
      {diff != null && (
        <>
          {" · "}
          <span className={diff > 0 ? "text-[var(--up)]" : diff < 0 ? "text-[var(--down)]" : ""}>
            {diff > 0 ? "+" : ""}
            {diff.toLocaleString()}
          </span>{" "}
          in 24h
        </>
      )}
    </>
  );
}

/** A compact list of items with their price and ~24h change (home page). */
function MoverList({
  rows,
  qs,
  showListings = false,
}: {
  rows: MoverRow[];
  qs: string;
  showListings?: boolean;
}) {
  return (
    <ul className="divide-y divide-[var(--border)]">
      {rows.map((r) => (
        <li key={r.itemId}>
          <Link
            href={`/items/${r.itemId}${qs}`}
            className="flex items-center gap-3 py-2 hover:bg-[var(--background)]"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--background)]">
              <ItemIcon src={r.iconUrl} size={28} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {r.name}
              </span>
              <span className="block truncate text-xs text-[var(--muted)]">
                {showListings ? <ListingsNote now={r.listings} prev={r.listingsPrev} /> : r.category}
              </span>
            </span>
            <span className="shrink-0 text-right text-sm tabular-nums">
              <span className="block font-medium" title={fullMesos(r.price)}>
                {mesos(r.price)}
              </span>
              <span className="block text-xs">
                {r.prev != null ? (
                  <Change cur={r.price} prev={r.prev} showAbs={false} />
                ) : (
                  <Updated at={r.updatedAt} />
                )}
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
              {ready
                ? "No moves this direction right now."
                : "Fills in once there's a day of hourly price readings."}
            </p>
          )}
        </div>
      ))}
      <p className="text-xs text-[var(--muted)] md:col-span-2">
        Current lowest listing vs. ~24 hours ago, for items with at least 20
        sales this week.
      </p>
    </section>
  );
}

export function ScrollMarketWidget({
  rows,
  qs,
}: {
  rows: MoverRow[];
  qs: string;
}) {
  return (
    <section className="card">
      <div className="mb-1 flex items-baseline justify-between">
        <h2 className="font-semibold">Scroll market</h2>
        <Link
          href={`/items?tab=use&category=Equipment+Scroll${qs ? `&${qs.slice(1)}` : ""}`}
          className="text-sm text-[var(--accent)] hover:underline"
        >
          All scrolls →
        </Link>
      </div>
      {rows.length ? (
        <MoverList rows={rows} qs={qs} showListings />
      ) : (
        <p className="py-4 text-sm text-[var(--muted)]">
          No scroll prices yet.
        </p>
      )}
      <p className="mt-1 text-xs text-[var(--muted)]">
        Most listed scrolls: lowest listing, its change and the change in listings over ~24h.
      </p>
    </section>
  );
}

export function BigSalesWidget({
  rows,
  qs,
}: {
  rows: BigSaleRow[];
  qs: string;
}) {
  return (
    <section className="card">
      <h2 className="mb-1 font-semibold">Most expensive sales · 24h</h2>
      {rows.length ? (
        <ul className="divide-y divide-[var(--border)]">
          {rows.map((r) => (
            <li key={`${r.itemId}-${JSON.stringify(r.stats)}`}>
              <Link
                href={`/items/${r.itemId}${qs}`}
                className="flex items-center gap-3 py-2 hover:bg-[var(--background)]"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--background)]">
                  <ItemIcon src={r.iconUrl} size={28} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {r.name}
                    {r.sales > 1 && (
                      <span className="text-[var(--muted)]">
                        {" "}
                        · {r.sales} sales
                      </span>
                    )}
                  </span>
                  <span
                    className={`block truncate text-xs ${r.grade === "scrolled" ? "text-[var(--accent)]" : "text-[var(--muted)]"}`}
                  >
                    {r.stats
                      ? `${r.grade} · ${describeRoll(r.stats)}`
                      : r.grade === "all"
                        ? ""
                        : r.grade}
                  </span>
                </span>
                <span className="shrink-0 text-right text-sm tabular-nums">
                  <span
                    className="block font-medium"
                    title={fullMesos(r.price)}
                  >
                    {mesos(r.price)}
                  </span>
                  <Updated at={r.soldAt} className="block" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-4 text-sm text-[var(--muted)]">
          No sales of 1M+ mesos seen in the last 24 hours yet.
        </p>
      )}
      <p className="mt-1 text-xs text-[var(--muted)]">
        Sales of 1M+ mesos per piece that the price feed has read, one row per
        distinct copy (same item and stats) at its top price; the time is when
        that sale happened.
      </p>
    </section>
  );
}

export function EquipMarketWidget({
  rows,
  qs,
  charts,
}: {
  rows: EquipRow[];
  qs: string;
  charts: EquipChart[];
}) {
  const names = new Map(rows.map((r) => [r.itemId, r.name]));
  return (
    <section className="card">
      <div className="mb-1 flex items-baseline justify-between">
        <h2 className="font-semibold">Level {TOP_GEAR_LEVEL} gear</h2>
        <Link
          href={`/items?tab=equip${qs ? `&${qs.slice(1)}` : ""}`}
          className="text-sm text-[var(--accent)] hover:underline"
        >
          All equipment →
        </Link>
      </div>
      {rows.length ? (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-[var(--muted)]">
            <tr>
              <th className="py-1 font-normal">Item</th>
              <th className="py-1 text-right font-normal">Lowest</th>
              <th className="py-1 text-right font-normal">Clean sales</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {rows.map((r) => (
              <tr key={r.itemId}>
                <td className="py-2">
                  <Link
                    href={`/items/${r.itemId}${qs}`}
                    className="flex items-center gap-3 hover:underline"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--background)]">
                      <ItemIcon src={r.iconUrl} size={28} />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">
                        {r.name}
                      </span>
                      <span className="block truncate text-xs text-[var(--muted)]">
                        <ListingsNote now={r.listings} prev={r.listingsPrev} />
                      </span>
                    </span>
                  </Link>
                </td>
                <td
                  className="py-2 text-right tabular-nums"
                  title={r.price != null ? fullMesos(r.price) : undefined}
                >
                  {mesos(r.price)}
                </td>
                <td
                  className="py-2 text-right tabular-nums"
                  title={r.clean != null ? fullMesos(r.clean) : undefined}
                >
                  {mesos(r.clean)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="py-4 text-sm text-[var(--muted)]">
          No level {TOP_GEAR_LEVEL} gear priced yet.
        </p>
      )}
      <p className="mt-1 text-xs text-[var(--muted)]">
        Most listed level {TOP_GEAR_LEVEL} equipment. Lowest = cheapest copy listed
        now, any roll; clean sales = median of recent sales with no upgrade slots used.
      </p>
      {charts.length > 0 && (
        <div className="mt-4 border-t border-[var(--border)] pt-3">
          <h3 className="mb-2 text-sm font-semibold">
            Price by roll · last 30 days
          </h3>
          <div className="grid gap-6 md:grid-cols-2">
            {charts.map((c) => (
              <div key={c.itemId}>
                <Link
                  href={`/items/${c.itemId}${qs}`}
                  className="mb-1 block truncate text-sm font-medium hover:underline"
                >
                  {names.get(c.itemId)}
                </Link>
                <EquipPriceChart data={c} size="sm" />
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
