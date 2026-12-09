import Link from "next/link";
import { getNxMarket } from "@/lib/nx-market";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos, nxRatio } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import { tableSort, withQuery } from "@/lib/table-sort";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";
import { SortHeader } from "@/components/sort-header";
import { Updated } from "@/components/updated";

export const metadata = { title: "NX market · Maple Portfolio" };

const STAMP_LIST = 20;
/** Stamp-shop items that open a crate listing instead of an item page. */
const STAMP_LINKS: Record<number, string> = { 5222100: "/indices/aurora" };

export default async function NxPage(props: PageProps<"/nx">) {
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const serverParam = one(sp.server);
  const { server } = await resolveServer(serverParam);
  const m = await getNxMarket(server);
  const group = m.groups.includes(one(sp.group) ?? "") ? one(sp.group)! : undefined;
  const ts = tableSort(
    { sort: one(sp.sort), dir: one(sp.dir) },
    { name: "asc", group: "asc", nx: "desc", mesos: "desc", ratio: "desc" },
    "ratio",
  );
  const base = { server: serverParam, group };
  const qs = serverParam ? `?server=${serverParam}` : "";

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
            What NX buys in mesos on {SERVER_LABELS[server]}
            {m.medianPerNx != null && <> · NX:mesos ≈ {nxRatio(m.medianPerNx)} (median)</>}
          </p>
        </div>
        <ServerTabs server={server} base="/nx" params={{ group, ...ts.current }} />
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
        <nav className="flex flex-wrap gap-1.5" aria-label="Group">
          <Chip href={withQuery("/nx", { server: serverParam, ...ts.current })} active={!group}>
            All
          </Chip>
          {m.groups.map((g) => (
            <Chip key={g} href={withQuery("/nx", { server: serverParam, group: g, ...ts.current })} active={group === g}>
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
          mesos 1 NX turns into when spent on the item and sold.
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
