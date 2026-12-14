import Link from "next/link";
import { notFound } from "next/navigation";
import { resolveServer } from "@/lib/viewer";
import { fullMesos, mesos } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import {
  COMPOSITE,
  INDEX_DEFS,
  NX_TOP_KEY,
  componentsOf,
  getIndexDef,
  itemIdsByGameId,
  levelAgo,
  loadIndexParts,
  loadIndexSeries,
} from "@/lib/market-indices";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { ServerTabs } from "@/components/server-tabs";
import { DailyChart } from "@/components/daily-chart";
import { LevelChange } from "@/components/level-change";

function titleOf(key: string) {
  return key === COMPOSITE.key ? COMPOSITE.name : getIndexDef(key)?.name;
}

export async function generateMetadata(props: PageProps<"/markets/[key]">) {
  const name = titleOf((await props.params).key);
  return { title: name ? `${name} · Maple Portfolio` : "Index not found" };
}

type Row = {
  label: string;
  href: string | null;
  weight: number;
  price: number | null;
  stale: boolean;
  weekAgo: number | null;
  monthAgo: number | null;
  sales7d: number;
};

export default async function MarketIndexPage(props: PageProps<"/markets/[key]">) {
  const { key } = await props.params;
  const name = titleOf(key);
  if (!name) notFound();
  const sp = await props.searchParams;
  const serverParam = Array.isArray(sp.server) ? sp.server[0] : sp.server;
  const { server } = await resolveServer(serverParam);
  const qs = serverParam ? `?server=${serverParam}` : "";
  const series = await loadIndexSeries(server);
  const points = series.get(key) ?? [];
  const last = points.at(-1) ?? null;

  const chart = (
    <div className="card space-y-6">
      <DailyChart id="level" points={points.map((p) => ({ day: p.day, value: p.level }))} title={`Level · ${SERVER_LABELS[server]}`} format="level" />
      {key !== COMPOSITE.key && (
        <DailyChart
          id="value"
          points={points.filter((p) => p.value != null).map((p) => ({ day: p.day, value: p.value! }))}
          title="Basket value"
          format="mesos"
        />
      )}
    </div>
  );
  const header = (description: string) => (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <Link href={`/markets${qs}`} className="text-sm text-[var(--accent)] hover:underline">
          ← Markets
        </Link>
        <h1 className="text-2xl font-semibold">{name}</h1>
        <p className="max-w-2xl text-sm text-[var(--muted)]">{description}</p>
      </div>
      <ServerTabs server={server} base={`/markets/${key}`} />
    </div>
  );

  if (key === COMPOSITE.key) {
    const total = Object.values(COMPOSITE.weights).reduce((s, w) => s + w, 0);
    return (
      <div className="space-y-8">
        {header(COMPOSITE.description)}
        {chart}
        <section className="space-y-2">
          <h2 className="font-semibold">Basket</h2>
          <div className="card overflow-x-auto p-0">
            <table className="table">
              <thead>
                <tr>
                  <th>Index</th>
                  <th className="num">Weight</th>
                  <th className="num">Level</th>
                  <th className="num">7D</th>
                  <th className="num">30D</th>
                </tr>
              </thead>
              <tbody>
                {INDEX_DEFS.indices.map((def) => {
                  const p = series.get(def.key) ?? [];
                  const cur = p.at(-1)?.level ?? null;
                  const w = COMPOSITE.weights[def.key] ?? 0;
                  return (
                    <tr key={def.key}>
                      <td>
                        <Link href={`/markets/${def.key}${qs}`} className="font-medium hover:underline">
                          {def.name}
                        </Link>
                      </td>
                      <td className="num">{total ? `${((w / total) * 100).toFixed(0)}%` : "—"}</td>
                      <td className="num">{cur != null ? cur.toFixed(1) : "—"}</td>
                      <td className="num">
                        <LevelChange cur={cur} prev={levelAgo(p, 7)} />
                      </td>
                      <td className="num">
                        <LevelChange cur={cur} prev={levelAgo(p, 30)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-[var(--muted)]">
            Each day the CPI moves by the weighted average of the indices&apos; changes (geometric), over the indices with a level
            both days.
          </p>
        </section>
      </div>
    );
  }

  const def = getIndexDef(key)!;
  const history = await loadIndexParts(server, key);
  const now = history.at(-1)?.parts ?? {};
  const ago = (n: number) => (history.length > n ? history[history.length - 1 - n].parts : {});
  const week = ago(7);
  const month = ago(30);
  const sales7d = (label: string) => history.slice(-7).reduce((s, h) => s + (h.parts[label]?.sales ?? 0), 0);

  let rows: Row[];
  if (key === NX_TOP_KEY) {
    // Parts are keyed by game ID: the day's top 100.
    const ids = Object.keys(now).map(Number);
    const res = ids.length
      ? await db.execute<{ id: number; game_id: number; name: string }>(
          sql`SELECT id, game_id, name FROM item WHERE game_id = ANY(${sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::int[]`})`,
        )
      : { rows: [] };
    const item = new Map(res.rows.map((r) => [String(r.game_id), { id: Number(r.id), name: r.name }]));
    rows = Object.entries(now).map(([gid, p]) => ({
      label: item.get(gid)?.name ?? `#${gid}`,
      href: item.get(gid) ? `/items/${item.get(gid)!.id}${qs}` : null,
      weight: 1,
      price: p.price,
      stale: p.stale,
      weekAgo: week[gid]?.price ?? null,
      monthAgo: month[gid]?.price ?? null,
      sales7d: sales7d(gid),
    }));
    rows.sort((a, b) => (b.price ?? 0) - (a.price ?? 0));
  } else {
    const comps = componentsOf(def);
    const single = comps.flatMap((c) => (c.items?.length === 1 && !c.match ? [c.items[0]] : []));
    const pageOf = await itemIdsByGameId(single);
    rows = comps.map((c) => {
      const p = now[c.label];
      const itemId = c.items?.length === 1 && !c.match ? pageOf.get(c.items[0]) : undefined;
      return {
        label: c.label,
        href: itemId ? `/items/${itemId}${qs}` : null,
        weight: c.weight ?? 1,
        price: p?.price ?? null,
        stale: p?.stale ?? false,
        weekAgo: week[c.label]?.price ?? null,
        monthAgo: month[c.label]?.price ?? null,
        sales7d: sales7d(c.label),
      };
    });
  }
  const totalWeight = rows.reduce((s, r) => s + r.weight, 0);
  const hasRolls = def.components?.some((c) => c.stats || c.grade);

  return (
    <div className="space-y-8">
      {header(def.description)}
      {chart}
      <section className="space-y-2">
        <h2 className="font-semibold">{key === NX_TOP_KEY ? "Today's top 100" : "Components"}</h2>
        <div className="card overflow-x-auto p-0">
          <table className="table">
            <thead>
              <tr>
                <th>{key === NX_TOP_KEY ? "Item" : "Component"}</th>
                <th className="num">Price</th>
                <th className="num">7D</th>
                <th className="num">30D</th>
                <th className="num hidden sm:table-cell">Sales, 7 days</th>
                {key !== NX_TOP_KEY && <th className="num hidden md:table-cell">Weight</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td>
                    {r.href ? (
                      <Link href={r.href} className="font-medium hover:underline">
                        {r.label}
                      </Link>
                    ) : (
                      <span className="font-medium">{r.label}</span>
                    )}
                  </td>
                  <td className="num" title={fullMesos(r.price)}>
                    {mesos(r.price)}
                    {r.stale && <span className="block text-xs text-[var(--muted)]">no recent sales</span>}
                  </td>
                  <td className="num">
                    <LevelChange cur={r.price} prev={r.weekAgo} />
                  </td>
                  <td className="num">
                    <LevelChange cur={r.price} prev={r.monthAgo} />
                  </td>
                  <td className="num hidden sm:table-cell">{r.sales7d.toLocaleString("en-US")}</td>
                  {key !== NX_TOP_KEY && (
                    <td className="num hidden text-[var(--muted)] md:table-cell">
                      {totalWeight ? `${((r.weight / totalWeight) * 100).toFixed(1)}%` : "—"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--muted)]">
          Price is the median of each component&apos;s recent sales (widened to 3 or 7 days for thin markets).
          {last && ` ${last.priced} of ${last.total} components priced.`}
          {hasRolls && " Item pages break prices down by stat roll."}
        </p>
      </section>
    </div>
  );
}
