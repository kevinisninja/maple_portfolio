import Link from "next/link";
import { getNxMarket } from "@/lib/nx-market";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";

export const metadata = { title: "NX market · Maple Portfolio" };

const STAMP_LIST = 20;

export default async function NxPage(props: PageProps<"/nx">) {
  const sp = await props.searchParams;
  const serverParam = Array.isArray(sp.server) ? sp.server[0] : sp.server;
  const { server } = await resolveServer(serverParam);
  const m = await getNxMarket(server);
  const qs = serverParam ? `?server=${serverParam}` : "";
  // Best value for NX first; unpriced last.
  const rows = [...m.rows].sort((a, b) => (b.perNx ?? -1) - (a.perNx ?? -1) || a.name.localeCompare(b.name));
  const href = (itemId: number | null) => (itemId ? `/items/${itemId}${qs}` : undefined);

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">NX market</h1>
          <p className="text-sm text-[var(--muted)]">
            What NX buys in mesos on {SERVER_LABELS[server]}
            {m.medianPerNx != null && <> · 1 NX ≈ {Math.round(m.medianPerNx).toLocaleString()} mesos (median)</>}
          </p>
        </div>
        <ServerTabs server={server} base="/nx" />
      </div>

      <section className="space-y-3">
        <h2 className="font-semibold">Aurora Stamp shop</h2>
        <p className="text-sm text-[var(--muted)]">
          Every Mystery Fashion Crate reward can be exchanged for one Aurora Stamp, so a stamp costs about as much as the
          cheapest crate rewards on the market. Stamp prices assume buying the cheapest distinct rewards.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {m.stampItems.map((s) => {
            const cost = m.stampCost(s.stamps);
            return (
              <div key={s.gameId} className="card flex items-center gap-3 p-3">
                <ItemIcon src={s.iconUrl} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{s.name}</div>
                  <div className="text-xs text-[var(--muted)]">{s.stamps} stamps</div>
                </div>
                <div className="text-right text-sm tabular-nums">
                  <div className="font-semibold" title={cost != null ? fullMesos(cost) : undefined}>{mesos(cost)}</div>
                  <div className="text-xs text-[var(--muted)]">market {mesos(s.price)}</div>
                </div>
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
                <span className="tabular-nums">{mesos(r.price)}</span>
              </li>
            ))}
          </ol>
        </details>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Cash Shop items</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-[var(--muted)]">
            <tr>
              <th className="py-2 font-normal">Item</th>
              <th className="hidden py-2 font-normal sm:table-cell">Group</th>
              <th className="py-2 text-right font-normal">NX</th>
              <th className="py-2 text-right font-normal">Mesos</th>
              <th className="py-2 text-right font-normal">Mesos / NX</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {rows.map((r) => (
              <tr key={r.gameId}>
                <td className="py-2">
                  <span className="flex items-center gap-2">
                    <ItemIcon src={r.iconUrl} size={24} />
                    {href(r.itemId) ? (
                      <Link href={href(r.itemId)!} className="hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      r.name
                    )}
                  </span>
                </td>
                <td className="hidden py-2 text-[var(--muted)] sm:table-cell">{r.group}</td>
                <td className="py-2 text-right tabular-nums">{r.nx.toLocaleString()}</td>
                <td className="py-2 text-right tabular-nums" title={r.price != null ? fullMesos(r.price) : undefined}>
                  {mesos(r.price)}
                </td>
                <td className="py-2 text-right font-medium tabular-nums">{r.perNx != null ? Math.round(r.perNx).toLocaleString() : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-[var(--muted)]">
          NX prices are the regular single-unit Cash Shop prices (
          <a href={m.source} className="underline">
            Nexon
          </a>
          ); bundles and sales are cheaper. Mesos are current market prices from mesos.watch.
        </p>
      </section>
    </div>
  );
}
