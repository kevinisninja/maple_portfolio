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
import { fullMesos, mesos } from "@/lib/format";
import { todayUtc } from "@/lib/dates";
import { SERVER_LABELS } from "@/lib/servers";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";
import { IndexChart } from "@/components/index-chart";
import { PriceDistribution } from "@/components/price-distribution";
import { Change } from "@/components/change";

/** Ascending comparators; `first` is the direction a column sorts in when first clicked. */
const SORTS = {
  name: { first: "asc", cmp: (a: IndexRow, b: IndexRow) => a.name.localeCompare(b.name) },
  value: { first: "desc", cmp: (a: IndexRow, b: IndexRow) => a.price! - b.price! },
  rate: { first: "desc", cmp: (a: IndexRow, b: IndexRow) => a.rate - b.rate },
} as const;
type SortKey = keyof typeof SORTS;
type Dir = "asc" | "desc";
const DEFAULT_SORT: SortKey = "rate";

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
  const sortParam = one(sp.sort);
  const sort: SortKey = sortParam && sortParam in SORTS ? (sortParam as SortKey) : DEFAULT_SORT;
  const dirParam = one(sp.dir);
  const dir: Dir = dirParam === "asc" || dirParam === "desc" ? dirParam : SORTS[sort].first;
  const { server } = await resolveServer(serverParam);
  const today = todayUtc();

  const [{ rows, now, dayAgo, history, asOf }] = await getCrateIndices(server, [crate]);
  const sign = dir === "asc" ? 1 : -1;
  const sorted = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      // Unpriced items stay at the bottom in either direction when sorting by value.
      if (sort === "value" && (a.r.price == null || b.r.price == null)) {
        return Number(a.r.price == null) - Number(b.r.price == null) || a.i - b.i;
      }
      return sign * SORTS[sort].cmp(a.r, b.r) || a.i - b.i; // tie-break: official table order
    })
    .map((x) => x.r);
  const unmatched = rows.filter((r) => r.itemId == null).length;
  /** Clicking the active column flips its direction; another column starts at its default. */
  const sortHref = (k: SortKey) => {
    const nextDir: Dir = k === sort ? (dir === "asc" ? "desc" : "asc") : SORTS[k].first;
    const isDefault = k === DEFAULT_SORT && nextDir === SORTS[k].first;
    const qs = new URLSearchParams(
      Object.entries({ server: serverParam, sort: isDefault ? undefined : k, dir: isDefault ? undefined : nextDir }).filter(
        (e): e is [string, string] => e[1] != null,
      ),
    ).toString();
    return `/indices/${crate.slug}${qs ? `?${qs}` : ""}`;
  };
  const sortParams = sort === DEFAULT_SORT && dir === SORTS[sort].first ? {} : { sort, dir };
  const header = (k: SortKey, label: string, numeric = false) => (
    <th className={numeric ? "num" : undefined} aria-sort={k === sort ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <Link
        href={sortHref(k)}
        scroll={false}
        className={`inline-flex items-center gap-1 hover:text-[var(--foreground)] ${k === sort ? "text-[var(--foreground)]" : ""}`}
      >
        {label}
        <span aria-hidden className={k === sort ? "" : "opacity-0"}>
          {k === sort && dir === "asc" ? "▲" : "▼"}
        </span>
      </Link>
    </th>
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
          <ServerTabs server={server} base={`/indices/${crate.slug}`} params={sortParams} />
        </div>

        {now ? (
          <>
            <IndexChart
              points={history}
              live={now.value}
              now={asOf}
              title={`Index value · ${SERVER_LABELS[server]}`}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Stat label="Expected payout per crate" hint="Σ drop rate × value · change over 24h">
                <span title={fullMesos(now.expected)}>{mesos(now.expected)}</span>
                {dayAgo?.expected != null && (
                  <span className="ml-2 text-sm font-normal">
                    <Change cur={now.expected} prev={dayAgo.expected} showAbs={false} />
                  </span>
                )}
              </Stat>
              <Stat label="Items priced" hint={`${formatRate(now.coverage)} of drops`}>
                {now.priced} / {rows.length}
              </Stat>
            </div>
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
