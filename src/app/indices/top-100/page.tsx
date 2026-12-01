import Link from "next/link";
import { CRATES, formatRate, getTopIndex, priceDistribution, TOP_N } from "@/lib/crates";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";
import { IndexChart } from "@/components/index-chart";
import { PriceDistribution } from "@/components/price-distribution";

export const metadata = { title: `NX ${TOP_N} · Maple Portfolio` };

export default async function TopIndexPage(props: PageProps<"/indices/top-100">) {
  const sp = await props.searchParams;
  const serverParam = Array.isArray(sp.server) ? sp.server[0] : sp.server;
  const { server } = await resolveServer(serverParam);
  const qs = serverParam ? `?server=${serverParam}` : "";
  const { rows, value, universe, history, asOf } = await getTopIndex(server);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">NX {TOP_N}</h1>
          <p className="text-sm text-[var(--muted)]">
            Sum of the {TOP_N} most valuable items across all {CRATES.length} Mystery Fashion Crates. Picked from{" "}
            {universe} items and re-ranked on each day&apos;s prices.
          </p>
        </div>
        <ServerTabs server={server} base="/indices/top-100" />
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
                  <th className="num w-10">#</th>
                  <th>Item</th>
                  <th className="hidden sm:table-cell">Drops from</th>
                  <th className="num">Value</th>
                  <th className="num">Weight</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.gameId}>
                    <td className="num text-[var(--muted)]">{i + 1}</td>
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
                    </td>
                    <td className="num text-[var(--muted)]">{value ? `${((r.price / value) * 100).toFixed(1)}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Link href={`/indices${qs}`} className="block text-center text-sm text-[var(--accent)] hover:underline">
        ← All indices
      </Link>
    </div>
  );
}
