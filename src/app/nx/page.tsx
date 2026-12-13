import Link from "next/link";
import { getNxMarket, nxRatioHistory } from "@/lib/nx-market";
import { formatSaleWindow, getCrateIndices, getTopIndex, isOnSale, releasedCrates, TOP_N } from "@/lib/crates";
import { todayUtc } from "@/lib/dates";
import { Change } from "@/components/change";
import { NxRatioChart } from "@/components/nx-ratio-chart";
import { Sparkline } from "@/components/sparkline";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos, nxRatio } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import { tableSort, withQuery } from "@/lib/table-sort";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";
import { SortHeader } from "@/components/sort-header";
import { Updated } from "@/components/updated";

export const metadata = { title: "NX market · Maple Portfolio" };

type CrateSortKey = "name" | "value" | "expected";

const STAMP_LIST = 20;
/** Stamp-shop items that open a crate listing instead of an item page. */
const STAMP_LINKS: Record<number, string> = { 5222100: "/indices/aurora" };

export default async function NxPage(props: PageProps<"/nx">) {
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const serverParam = one(sp.server);
  const { server } = await resolveServer(serverParam);
  const today = todayUtc();
  // On-sale crates first, then most recent first.
  const crates = releasedCrates(today).sort(
    (a, b) => Number(isOnSale(b, today)) - Number(isOnSale(a, today)) || b.availableFrom.localeCompare(a.availableFrom),
  );
  const [m, top, crateIndices] = await Promise.all([
    getNxMarket(server),
    getTopIndex(server, { coarse: true }),
    getCrateIndices(server, crates, { coarse: true }),
  ]);
  const ratioHistory = await nxRatioHistory(server, m.medianPerNx);
  const group = m.groups.includes(one(sp.group) ?? "") ? one(sp.group)! : undefined;
  // Two sortable tables on one page: Cash Shop uses ?sort/dir, crates use ?csort/cdir.
  const ts = tableSort(
    { sort: one(sp.sort), dir: one(sp.dir) },
    { name: "asc", group: "asc", nx: "desc", mesos: "desc", ratio: "desc" },
    "ratio",
  );
  // No crate sort param: on-sale crates first, then newest.
  const cs = tableSort<CrateSortKey>({ sort: one(sp.csort), dir: one(sp.cdir) }, { name: "asc", value: "desc", expected: "desc" });
  const crateParams = (p: Record<string, string>) => (p.sort ? { csort: p.sort, cdir: p.dir } : {});
  const base = { server: serverParam, group, ...crateParams(cs.current) };
  const qs = serverParam ? `?server=${serverParam}` : "";

  const crateMeasure = (x: (typeof crateIndices)[number]) =>
    cs.sort === "value" ? x.now?.value : cs.sort === "expected" ? x.now?.expected : undefined;
  const indices =
    cs.sort === "name"
      ? [...crateIndices].sort((a, b) => cs.sign * a.crate.name.localeCompare(b.crate.name))
      : cs.sort
        ? // Unpriced crates stay last either way.
          [...crateIndices].sort((a, b) => {
            const x = crateMeasure(a);
            const y = crateMeasure(b);
            return x == null || y == null ? Number(x == null) - Number(y == null) : cs.sign * (x - y);
          })
        : crateIndices;
  const crateHeader = (k: CrateSortKey, label: string) => (
    <SortHeader
      label={label}
      numeric={k !== "name"}
      active={cs.sort === k}
      dir={cs.dir}
      href={withQuery("/nx", { server: serverParam, group, ...ts.current, ...crateParams(cs.next(k)) })}
    />
  );
  const spark = (history: { value: number }[], live: number | null | undefined) => [
    ...history.map((p) => p.value),
    ...(live != null ? [live] : []),
  ];

  const key = {
    name: (r: (typeof m.rows)[number]) => r.name,
    group: (r: (typeof m.rows)[number]) => r.group,
    nx: (r: (typeof m.rows)[number]) => r.nx,
    mesos: (r: (typeof m.rows)[number]) => r.price,
    ratio: (r: (typeof m.rows)[number]) => r.perNx,
  }[ts.sort ?? "ratio"];
  const rows = m.rows
    .filter((r) => !group || r.group === group)
    .sort((a, b) => {
      const x = key(a);
      const y = key(b);
      // Unpriced rows stay last in either direction.
      if (x == null || y == null) return Number(x == null) - Number(y == null) || a.name.localeCompare(b.name);
      const c = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
      return ts.sign * c || a.name.localeCompare(b.name);
    });
  const header = (k: Parameters<typeof ts.next>[0], label: string, numeric = false, className = "") => (
    <SortHeader
      label={label}
      href={withQuery("/nx", { ...base, ...ts.next(k) })}
      active={ts.sort === k}
      dir={ts.dir}
      numeric={numeric}
      className={className}
    />
  );

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">NX market</h1>
          <p className="text-sm text-[var(--muted)]">
            Mystery Fashion Crates and what NX buys in mesos on {SERVER_LABELS[server]}
            {m.medianPerNx != null && <> · NX:mesos ≈ {nxRatio(m.medianPerNx)} (median)</>}
          </p>
        </div>
        <ServerTabs server={server} base="/nx" params={{ group, ...ts.current, ...crateParams(cs.current) }} />
      </div>

      <section className="space-y-3">
        <h2 className="font-semibold">Crates</h2>
        <Link
          href={`/indices/top-100${qs}`}
          className="card flex flex-wrap items-center gap-x-4 gap-y-2 p-4 transition-colors hover:border-[var(--accent)]"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-semibold">NX {TOP_N}</span>
            <span className="block text-xs text-[var(--muted)]">
              The {TOP_N} most valuable items across all {crates.length} crates ({top.universe} items in total)
            </span>
          </span>
          <Sparkline values={spark(top.history, top.value)} label={`NX ${TOP_N}, past 30 days`} />
          <span className="w-36 shrink-0 text-right">
            <span className="block text-lg font-semibold tabular-nums">{mesos(top.value)}</span>
            <span className="block text-xs">
              {top.value != null && top.dayAgo != null ? (
                <Change cur={top.value} prev={top.dayAgo.value} showAbs={false} />
              ) : (
                <span className="text-[var(--muted)]">{top.value == null ? "No prices yet" : "—"}</span>
              )}
            </span>
          </span>
        </Link>

        <div className="card overflow-x-auto p-0">
          <table className="table">
            <thead>
              <tr>
                {crateHeader("name", "Crate")}
                <th className="hidden sm:table-cell">30D</th>
                {crateHeader("value", "Index value")}
                {crateHeader("expected", "Expected payout")}
              </tr>
            </thead>
            <tbody>
              {indices.map(({ crate, now, dayAgo, history }) => (
                <tr key={crate.slug} className="hover:bg-[color-mix(in_srgb,var(--foreground)_4%,transparent)]">
                  <td>
                    <Link href={`/indices/${crate.slug}${qs}`} className="flex items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--background)]">
                        <ItemIcon src={crate.gameId != null ? `/items/${crate.gameId}.png` : null} size={32} />
                      </span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium hover:underline">{crate.name}</span>
                          {isOnSale(crate, today) && (
                            <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-medium text-[var(--accent-fg)]">
                              On sale
                            </span>
                          )}
                        </span>
                        <span className="block text-xs text-[var(--muted)]">
                          {formatSaleWindow(crate)} · {crate.items.length} items
                          {now && now.priced < crate.items.length && ` · ${now.priced} priced`}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="hidden sm:table-cell">
                    <Sparkline values={spark(history, now?.value)} label={`${crate.name}, past 30 days`} />
                  </td>
                  <td className="num">
                    <span className="block font-semibold">{mesos(now?.value)}</span>
                    <span className="block text-xs">
                      {now && dayAgo ? <Change cur={now.value} prev={dayAgo.value} showAbs={false} /> : <span className="text-[var(--muted)]">—</span>}
                    </span>
                  </td>
                  <td className="num">
                    <span className="block">{mesos(now?.expected)}</span>
                    <span className="block text-xs">
                      {now && dayAgo?.expected != null ? (
                        <Change cur={now.expected} prev={dayAgo.expected} showAbs={false} />
                      ) : (
                        <span className="text-[var(--muted)]">—</span>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--muted)]">
          Index value is the meso sum of every item in a crate. Expected payout weights each item by its drop rate, so it
          is what one crate is worth on average. Changes are over the last 24 hours. Rates are from Nexon&apos;s official
          probability posts.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Aurora Stamp shop</h2>
        <p className="text-sm text-[var(--muted)]">
          Every Mystery Fashion Crate reward can be exchanged for one Aurora Stamp, so a stamp costs about as much as the
          cheapest crate rewards on the market. Stamp prices assume buying the cheapest distinct rewards.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {m.stampItems.map((s) => {
            const cost = m.stampCost(s.stamps);
            const to = STAMP_LINKS[s.gameId] ? `${STAMP_LINKS[s.gameId]}${qs}` : s.itemId ? `/items/${s.itemId}${qs}` : null;
            const body = (
              <>
                <ItemIcon src={s.iconUrl} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{s.name}</div>
                  <div className="text-xs text-[var(--muted)]">{s.stamps} stamps</div>
                </div>
                <div className="text-right text-sm tabular-nums">
                  <div className="font-semibold" title={cost != null ? fullMesos(cost) : undefined}>
                    {mesos(cost)}
                  </div>
                  <div className="text-xs text-[var(--muted)]">market {mesos(s.price)}</div>
                  <Updated at={s.updatedAt} className="block" />
                </div>
              </>
            );
            return to ? (
              <Link key={s.gameId} href={to} className="card flex items-center gap-3 p-3 transition-colors hover:border-[var(--accent)]">
                {body}
              </Link>
            ) : (
              <div key={s.gameId} className="card flex items-center gap-3 p-3">
                {body}
              </div>
            );
          })}
        </div>
        <details className="card p-3">
          <summary className="cursor-pointer text-sm font-medium">The {STAMP_LIST} cheapest crate rewards</summary>
          <ol className="mt-3 divide-y divide-[var(--border)] text-sm">
            {m.cheapestRewards.slice(0, STAMP_LIST).map((r, i) => (
              <li key={r.gameId} className="flex items-center gap-3 py-1.5">
                <span className="w-5 text-right text-xs text-[var(--muted)] tabular-nums">{i + 1}</span>
                <ItemIcon src={r.iconUrl} size={24} />
                <Link href={`/items/${r.itemId}${qs}`} className="min-w-0 flex-1 truncate hover:underline">
                  {r.name}
                </Link>
                <Updated at={r.updatedAt} />
                <span className="w-16 text-right tabular-nums">{mesos(r.price)}</span>
              </li>
            ))}
          </ol>
        </details>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Cash Shop items</h2>
        <div className="card p-4">
          <NxRatioChart points={ratioHistory} title={`NX : mesos · ${SERVER_LABELS[server]} · daily median over Cash Shop items`} />
        </div>
        <nav className="flex flex-wrap gap-1.5" aria-label="Group">
          <Chip href={withQuery("/nx", { server: serverParam, ...ts.current, ...crateParams(cs.current) })} active={!group}>
            All
          </Chip>
          {m.groups.map((g) => (
            <Chip key={g} href={withQuery("/nx", { server: serverParam, group: g, ...ts.current, ...crateParams(cs.current) })} active={group === g}>
              {g}
            </Chip>
          ))}
        </nav>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-[var(--muted)]">
            <tr>
              {header("name", "Item")}
              {header("group", "Group", false, "hidden sm:table-cell")}
              {header("nx", "NX", true)}
              {header("mesos", "Mesos", true)}
              {header("ratio", "NX : mesos", true)}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {rows.map((r) => (
              <tr key={r.gameId}>
                <td className="py-2">
                  <span className="flex items-center gap-2">
                    <ItemIcon src={r.iconUrl} size={24} />
                    {r.itemId ? (
                      <Link href={`/items/${r.itemId}${qs}`} className="hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      r.name
                    )}
                  </span>
                </td>
                <td className="hidden py-2 text-[var(--muted)] sm:table-cell">{r.group}</td>
                <td className="num py-2">{r.nx.toLocaleString()}</td>
                <td className="num py-2" title={r.price != null ? fullMesos(r.price) : undefined}>
                  {mesos(r.price)}
                  <Updated at={r.updatedAt} className="block" />
                </td>
                <td className="num py-2 font-medium">{nxRatio(r.perNx)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-[var(--muted)]">
          NX prices are the regular single-unit Cash Shop prices (
          <a href={m.source} className="underline">
            Nexon
          </a>
          ); bundles and sales are cheaper. Mesos are the current lowest listings on mesos.watch. NX:mesos is how many
          mesos 1 NX turns into when spent on the item and sold. The chart uses each day&apos;s price history (an item with no
          price that day keeps its last one); today&apos;s point is the live median above.
        </p>
      </section>
    </div>
  );
}

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "page" : undefined}
      className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
        active
          ? "border-[var(--accent)] bg-[var(--accent)] text-white"
          : "border-[var(--border)] hover:border-[var(--accent)]"
      }`}
    >
      {children}
    </Link>
  );
}
