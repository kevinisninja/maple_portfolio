import Link from "next/link";
import { formatRate, releasedCrates, getTopIndex, priceDistribution, TOP_N } from "@/lib/crates";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import { ItemIcon } from "@/components/item-icon";
import { Updated } from "@/components/updated";
import { ServerTabs } from "@/components/server-tabs";
import { IndexChart } from "@/components/index-chart";
import { PriceDistribution } from "@/components/price-distribution";
import { SortHeader } from "@/components/sort-header";
import { tableSort, withQuery } from "@/lib/table-sort";

export const metadata = { title: `NX ${TOP_N} · Maple Portfolio` };

export default async function TopIndexPage(props: PageProps<"/indices/top-100">) {
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const serverParam = one(sp.server);
  // Rank and value sort the same way; rank reads naturally ascending (#1 first).
  const ts = tableSort({ sort: one(sp.sort), dir: one(sp.dir) }, { rank: "asc", name: "asc", value: "desc" }, "rank");
  const { server } = await resolveServer(serverParam);
  const qs = serverParam ? `?server=${serverParam}` : "";
  const { rows, value, universe, history, asOf } = await getTopIndex(server);
  const ranked = rows.map((r, i) => ({ ...r, rank: i + 1 }));
  const sorted =
    ts.sort === "name"
      ? [...ranked].sort((a, b) => ts.sign * a.name.localeCompare(b.name) || a.rank - b.rank)
      : [...ranked].sort((a, b) => (ts.sort === "rank" ? ts.sign : -ts.sign) * (a.rank - b.rank));
  const header = (k: "rank" | "name" | "value", label: string, numeric = false, className = "") => (
    <SortHeader
      label={label}
      numeric={numeric}
      className={className}
      active={ts.sort === k}
      dir={ts.dir}
      href={withQuery("/indices/top-100", { server: serverParam, ...ts.next(k) })}
    />
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">NX {TOP_N}</h1>
          <p className="text-sm text-[var(--muted)]">
            Sum of the {TOP_N} most valuable items across all {releasedCrates().length} Mystery Fashion Crates. Picked from{" "}
            {universe} items and re-ranked on each day&apos;s prices.
          </p>
        </div>
        <ServerTabs server={server} base="/indices/top-100" params={ts.current} />
      </div>

      {value != null ? (
        <IndexChart points={history} live={value} now={asOf} title={`Index value · ${SERVER_LABELS[server]}`} />
      ) : (
        <div className="card text-sm text-[var(--muted)]">No crate items have a price on {SERVER_LABELS[server]} yet.</div>
      )}

      <PriceDistribution buckets={priceDistribution(rows)} />

      {rows.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Constituents</h2>
          <div className="card overflow-x-auto p-0">
            <table className="table">
              <thead>
                <tr>
                  {header("rank", "#", true, "w-14")}
                  {header("name", "Item")}
                  <th className="hidden sm:table-cell">Drops from</th>
                  {header("value", "Value", true)}
                  <th className="num">Weight</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.gameId}>
                    <td className="num text-[var(--muted)]">{r.rank}</td>
                    <td>
                      <Link href={`/items/${r.itemId}${qs}`} className="flex items-center gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--background)]">
                          <ItemIcon src={r.iconUrl} size={32} />
                        </span>
                        <span className="font-medium hover:underline">{r.name}</span>
                      </Link>
                    </td>
                    <td className="hidden text-xs sm:table-cell">
                      {r.crates.map((c, j) => (
                        <span key={c.slug}>
                          {j > 0 && ", "}
                          <Link href={`/indices/${c.slug}${qs}`} className="text-[var(--muted)] hover:underline">
                            {c.name}
                          </Link>{" "}
                          <span className="text-[var(--muted)]">({formatRate(c.rate)})</span>
                        </span>
                      ))}
                    </td>
                    <td className="num" title={fullMesos(r.price)}>
                      {mesos(r.price)}
                      <Updated at={r.updatedAt} className="block" />
                    </td>
                    <td className="num text-[var(--muted)]">{value ? `${((r.price / value) * 100).toFixed(1)}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Link href={`/nx${qs}`} className="block text-center text-sm text-[var(--accent)] hover:underline">
        ← NX market
      </Link>
    </div>
  );
}
