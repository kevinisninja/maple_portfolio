import Link from "next/link";
import { CRATES, formatSaleWindow, getCrateIndices, getTopIndex, isOnSale, TOP_N } from "@/lib/crates";
import { resolveServer } from "@/lib/viewer";
import { mesos } from "@/lib/format";
import { todayUtc } from "@/lib/dates";
import { SERVER_LABELS } from "@/lib/servers";
import { Change } from "@/components/change";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";
import { Sparkline } from "@/components/sparkline";
import { SortHeader } from "@/components/sort-header";
import { tableSort, withQuery } from "@/lib/table-sort";

export const metadata = { title: "Indices · Maple Portfolio" };

export default async function IndicesPage(props: PageProps<"/indices">) {
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const serverParam = one(sp.server);
  // No sort param: on-sale crates first, then newest.
  const ts = tableSort({ sort: one(sp.sort), dir: one(sp.dir) }, { name: "asc", value: "desc", expected: "desc" });
  const { server } = await resolveServer(serverParam);
  const today = todayUtc();
  const qs = serverParam ? `?server=${serverParam}` : "";
  // On-sale crates first, then most recent first.
  const crates = [...CRATES].sort(
    (a, b) => Number(isOnSale(b, today)) - Number(isOnSale(a, today)) || b.availableFrom.localeCompare(a.availableFrom),
  );
  const [top, unsorted] = await Promise.all([
    getTopIndex(server, { coarse: true }),
    getCrateIndices(server, crates, { coarse: true }),
  ]);
  const measure = (x: (typeof unsorted)[number]) =>
    ts.sort === "value" ? x.now?.value : ts.sort === "expected" ? x.now?.expected : undefined;
  const indices =
    ts.sort === "name"
      ? [...unsorted].sort((a, b) => ts.sign * a.crate.name.localeCompare(b.crate.name))
      : ts.sort
        ? // Unpriced crates stay last either way.
          [...unsorted].sort((a, b) => {
            const x = measure(a);
            const y = measure(b);
            return x == null || y == null ? Number(x == null) - Number(y == null) : ts.sign * (x - y);
          })
        : unsorted;
  const header = (k: "name" | "value" | "expected", label: string) => (
    <SortHeader
      label={label}
      numeric={k !== "name"}
      active={ts.sort === k}
      dir={ts.dir}
      href={withQuery("/indices", { server: serverParam, ...ts.next(k) })}
    />
  );
  const spark = (history: { value: number }[], live: number | null | undefined) => [
    ...history.map((p) => p.value),
    ...(live != null ? [live] : []),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Indices</h1>
          <p className="text-sm text-[var(--muted)]">
            Mystery Fashion Crates as market indices · prices on {SERVER_LABELS[server]}
          </p>
        </div>
        <ServerTabs server={server} base="/indices" params={ts.current} />
      </div>

      <Link
        href={`/indices/top-100${qs}`}
        className="card flex flex-wrap items-center gap-x-4 gap-y-2 p-4 transition-colors hover:border-[var(--accent)]"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-semibold">NX {TOP_N}</span>
          <span className="block text-xs text-[var(--muted)]">
            The {TOP_N} most valuable items across all {CRATES.length} crates ({top.universe} items in total)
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
              {header("name", "Crate")}
              <th className="hidden sm:table-cell">30D</th>
              {header("value", "Index value")}
              {header("expected", "Expected payout")}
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
    </div>
  );
}
