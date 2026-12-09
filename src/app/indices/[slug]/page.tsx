import Link from "next/link";
import { notFound } from "next/navigation";
import {
  formatCratePrice,
  formatRate,
  formatSaleWindow,
  getCrate,
  getCrateIndices,
  isOnSale,
  priceDistribution,
  type IndexRow,
} from "@/lib/crates";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos, nxRatio } from "@/lib/format";
import { getNxMarket, marketPriceOf } from "@/lib/nx-market";
import { todayUtc } from "@/lib/dates";
import { SERVER_LABELS } from "@/lib/servers";
import { ItemIcon } from "@/components/item-icon";
import { Updated } from "@/components/updated";
import { ServerTabs } from "@/components/server-tabs";
import { IndexChart } from "@/components/index-chart";
import { PriceDistribution } from "@/components/price-distribution";
import { Change } from "@/components/change";
import { SortHeader } from "@/components/sort-header";
import { tableSort, withQuery } from "@/lib/table-sort";

/** Ascending comparators per sortable column. */
const COMPARE = {
  name: (a: IndexRow, b: IndexRow) => a.name.localeCompare(b.name),
  value: (a: IndexRow, b: IndexRow) => a.price! - b.price!,
  rate: (a: IndexRow, b: IndexRow) => a.rate - b.rate,
};
type SortKey = keyof typeof COMPARE;

export async function generateMetadata(props: PageProps<"/indices/[slug]">) {
  const crate = getCrate((await props.params).slug);
  return { title: crate ? `${crate.name} index · Maple Portfolio` : "Crate not found" };
}

export default async function CrateIndexPage(props: PageProps<"/indices/[slug]">) {
  const crate = getCrate((await props.params).slug);
  if (!crate) notFound();
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const serverParam = one(sp.server);
  const ts = tableSort({ sort: one(sp.sort), dir: one(sp.dir) }, { name: "asc", value: "desc", rate: "desc" }, "rate");
  const sort = ts.sort!;
  const { server } = await resolveServer(serverParam);
  const today = todayUtc();

  // Meso price of the crate itself: Aurora crates cost stamps (the cheapest crate rewards);
  // NX crates on sale trade on the market, so 1 and 11 are worth their market price.
  const stampCrate = crate.price.currency === "Aurora Stamps";
  const onSale = isOnSale(crate, today);
  const [[{ rows, now, dayAgo, history, asOf }], nxMarket, ownPrice] = await Promise.all([
    getCrateIndices(server, [crate]),
    stampCrate ? getNxMarket(server) : null,
    !stampCrate && onSale && crate.gameId != null ? marketPriceOf(server, crate.gameId) : null,
  ]);
  const stampCost = nxMarket?.stampCost(crate.price.single) ?? null;
  const sorted = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      // Unpriced items stay at the bottom in either direction when sorting by value.
      if (sort === "value" && (a.r.price == null || b.r.price == null)) {
        return Number(a.r.price == null) - Number(b.r.price == null) || a.i - b.i;
      }
      return ts.sign * COMPARE[sort](a.r, b.r) || a.i - b.i; // tie-break: official table order
    })
    .map((x) => x.r);
  const unmatched = rows.filter((r) => r.itemId == null).length;
  const header = (k: SortKey, label: string, numeric = false) => (
    <SortHeader
      label={label}
      numeric={numeric}
      active={k === sort}
      dir={ts.dir}
      href={withQuery(`/indices/${crate.slug}`, { server: serverParam, ...ts.next(k) })}
    />
  );

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_300px]">
      <div className="min-w-0 space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--card)]">
              <ItemIcon src={crate.gameId != null ? `/items/${crate.gameId}.png` : null} size={48} />
            </span>
            <div>
              <h1 className="text-2xl font-semibold">{crate.name}</h1>
              <p className="text-sm text-[var(--muted)]">
                Crate index · {crate.items.length} items
                {isOnSale(crate, today) && <span className="ml-2 font-medium text-[var(--accent)]">On sale</span>}
              </p>
            </div>
          </div>
          <ServerTabs server={server} base={`/indices/${crate.slug}`} params={ts.current} />
        </div>

        {now ? (
          <>
            <IndexChart
              points={history}
              live={now.value}
              now={asOf}
              title={`Index value · ${SERVER_LABELS[server]}`}
            />
            <Stat label="Expected payout per crate" hint="Σ drop rate × value · change over 24h">
              <span title={fullMesos(now.expected)}>{mesos(now.expected)}</span>
              {dayAgo?.expected != null && (
                <span className="ml-2 text-sm font-normal">
                  <Change cur={now.expected} prev={dayAgo.expected} showAbs={false} />
                </span>
              )}
            </Stat>
            <PriceDistribution buckets={priceDistribution(rows)} showRate />
          </>
        ) : (
          <div className="card text-sm text-[var(--muted)]">
            None of this crate&apos;s items have a price on {SERVER_LABELS[server]} yet.
          </div>
        )}

        <section className="space-y-2">
          <h2 className="font-semibold">Contents</h2>
          <div className="card overflow-x-auto p-0">
            <table className="table">
              <thead>
                <tr>
                  {header("name", "Item")}
                  {header("value", "Value", true)}
                  {header("rate", "Probability", true)}
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={`${r.name}:${r.gameId}`}>
                    <td>
                      <span className="flex items-center gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--background)]">
                          <ItemIcon src={r.iconUrl} size={32} />
                        </span>
                        {r.itemId != null ? (
                          <Link
                            href={`/items/${r.itemId}${serverParam ? `?server=${serverParam}` : ""}`}
                            className="font-medium hover:underline"
                          >
                            {r.name}
                          </Link>
                        ) : (
                          <span>
                            <span className="block font-medium">{r.name}</span>
                            <span className="block text-xs text-[var(--muted)]">Not in the item catalog yet</span>
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="num" title={r.price != null ? fullMesos(r.price) : undefined}>
                      {r.price != null ? mesos(r.price) : <span className="text-[var(--muted)]">—</span>}
                      <Updated at={r.updatedAt} className="block" />
                    </td>
                    <td className="num">{formatRate(r.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <aside className="space-y-6 lg:sticky lg:top-6 lg:self-start">
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">About this crate</h2>
          <dl className="divide-y divide-[var(--border)]">
            <Fact label="Sold">{formatSaleWindow(crate)}</Fact>
            <Fact label="Price">{formatCratePrice(crate)}</Fact>
          </dl>
          {stampCrate && (
            <div className="space-y-1">
              <h3 className="text-xs font-semibold tracking-wide text-[var(--muted)] uppercase">In mesos · {SERVER_LABELS[server]}</h3>
              <dl className="divide-y divide-[var(--border)]">
                <Fact label={`1 crate (${crate.price.single} stamps)`}>
                  <span title={stampCost != null ? fullMesos(stampCost) : undefined}>{mesos(stampCost)}</span>
                </Fact>
                {crate.price.bundle && (
                  <Fact label={`${crate.price.bundle.qty} crates (${crate.price.bundle.price} stamps)`}>
                    {mesos(stampCost != null ? (stampCost * crate.price.bundle.price) / crate.price.single : null)}
                  </Fact>
                )}
              </dl>
              <p className="text-xs text-[var(--muted)]">
                Every crate reward exchanges for one stamp, so {crate.price.single} stamps cost the {crate.price.single} cheapest crate
                rewards on the market.{" "}
                <Link href={`/nx${serverParam ? `?server=${serverParam}` : ""}`} className="text-[var(--accent)] hover:underline">
                  Which ones →
                </Link>
              </p>
            </div>
          )}
          {ownPrice && (
            <div className="space-y-1">
              <h3 className="text-xs font-semibold tracking-wide text-[var(--muted)] uppercase">In mesos · {SERVER_LABELS[server]}</h3>
              <dl className="divide-y divide-[var(--border)]">
                <Fact label={`1 crate (${crate.price.single.toLocaleString()} ${crate.price.currency})`}>
                  <span title={fullMesos(ownPrice.price)}>{mesos(ownPrice.price)}</span>
                  <span className="block text-xs text-[var(--muted)]">NX:mesos {nxRatio(ownPrice.price / crate.price.single)}</span>
                </Fact>
                {crate.price.bundle && (
                  <Fact label={`${crate.price.bundle.qty} crates (${crate.price.bundle.price.toLocaleString()} ${crate.price.currency})`}>
                    <span title={fullMesos(ownPrice.price * crate.price.bundle.qty)}>{mesos(ownPrice.price * crate.price.bundle.qty)}</span>
                    <span className="block text-xs text-[var(--muted)]">
                      NX:mesos {nxRatio((ownPrice.price * crate.price.bundle.qty) / crate.price.bundle.price)}
                    </span>
                  </Fact>
                )}
              </dl>
              <p className="text-xs text-[var(--muted)]">
                Unopened crates trade on the Free Market: this is the current lowest listing
                {crate.price.bundle && ` (× ${crate.price.bundle.qty} for the bundle)`}.{" "}
                <Link href={`/items/${ownPrice.itemId}${serverParam ? `?server=${serverParam}` : ""}`} className="text-[var(--accent)] hover:underline">
                  Price history →
                </Link>{" "}
                <Updated at={ownPrice.updatedAt} />
              </p>
            </div>
          )}
          <p className="text-xs text-[var(--muted)]">
            Index value is the meso sum of every item in the crate. Expected payout is the sum of each item&apos;s
            drop rate × value: what one crate is worth on average. Items without a price count as zero.
            {unmatched > 0 &&
              ` ${unmatched} item${unmatched === 1 ? " isn't" : "s aren't"} in the item catalog yet (added to the game after the last data update).`}
          </p>
          <p className="text-xs">
            <a href={crate.source} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">
              Official rates ↗
            </a>
            {crate.archivedSource && (
              <>
                {" · "}
                <a href={crate.archivedSource} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">
                  Archived copy ↗
                </a>
                <span className="block pt-1 text-[var(--muted)]">
                  Nexon updates this post for each crate rotation, so these rates come from an archived copy.
                </span>
              </>
            )}
          </p>
        </section>
        <Link
          href={`/indices${serverParam ? `?server=${serverParam}` : ""}`}
          className="block text-center text-sm text-[var(--accent)] hover:underline"
        >
          ← All crates
        </Link>
      </aside>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5">
      <dt className="text-[var(--muted)]">{label}</dt>
      <dd className="text-right tabular-nums">{children}</dd>
    </div>
  );
}

function Stat({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="card p-4">
      <div className="label">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{children}</div>
      <div className="text-xs text-[var(--muted)]">{hint}</div>
    </div>
  );
}
