import Link from "next/link";
import { resolveServer } from "@/lib/viewer";
import { mesos } from "@/lib/format";
import { SERVER_LABELS } from "@/lib/servers";
import { COMPOSITE, INDEX_DEFS, levelAgo, loadIndexSeries, type LevelPoint } from "@/lib/market-indices";
import { ServerTabs } from "@/components/server-tabs";
import { DailyChart } from "@/components/daily-chart";
import { Sparkline } from "@/components/sparkline";
import { LevelChange } from "@/components/level-change";

export const metadata = { title: "Markets · Maple Portfolio" };

export default async function MarketsPage(props: PageProps<"/markets">) {
  const sp = await props.searchParams;
  const serverParam = Array.isArray(sp.server) ? sp.server[0] : sp.server;
  const { server } = await resolveServer(serverParam);
  const qs = serverParam ? `?server=${serverParam}` : "";
  const series = await loadIndexSeries(server);
  const cpi = series.get(COMPOSITE.key) ?? [];
  const rows = INDEX_DEFS.indices.map((def) => ({ def, points: series.get(def.key) ?? [], weight: COMPOSITE.weights[def.key] ?? 0 }));
  const latest = (p: LevelPoint[]) => p.at(-1) ?? null;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Markets</h1>
          <p className="max-w-2xl text-sm text-[var(--muted)]">
            Daily indices of the markets that matter, rebuilt from every sale since launch. Each index starts at 100 on its
            first day of sales; 110 means its items cost 10% more than they did then.
          </p>
        </div>
        <ServerTabs server={server} base="/markets" />
      </div>

      <div className="card space-y-3">
        <DailyChart
          id="cpi"
          points={cpi.map((p) => ({ day: p.day, value: p.level }))}
          title={`${COMPOSITE.name} · ${SERVER_LABELS[server]}`}
          format="level"
        />
        <p className="text-xs text-[var(--muted)]">
          {COMPOSITE.description}{" "}
          <Link href={`/markets/${COMPOSITE.key}${qs}`} className="text-[var(--accent)] hover:underline">
            Weights →
          </Link>
        </p>
      </div>

      <section className="space-y-2">
        <h2 className="font-semibold">Indices</h2>
        <div className="card overflow-x-auto p-0">
          <table className="table">
            <thead>
              <tr>
                <th>Index</th>
                <th className="num">Level</th>
                <th className="num">1D</th>
                <th className="num">7D</th>
                <th className="num">30D</th>
                <th className="num hidden sm:table-cell">Basket value</th>
                <th className="num hidden md:table-cell">In CPI</th>
                <th className="hidden sm:table-cell">30 days</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ def, points, weight }) => {
                const last = latest(points);
                return (
                  <tr key={def.key}>
                    <td>
                      <Link href={`/markets/${def.key}${qs}`} className="font-medium hover:underline">
                        {def.name}
                      </Link>
                      {last && (
                        <span className="block text-xs text-[var(--muted)]">
                          {last.priced} of {last.total} priced
                        </span>
                      )}
                    </td>
                    <td className="num">{last ? last.level.toFixed(1) : "—"}</td>
                    <td className="num">
                      <LevelChange cur={last?.level ?? null} prev={levelAgo(points, 1)} />
                    </td>
                    <td className="num">
                      <LevelChange cur={last?.level ?? null} prev={levelAgo(points, 7)} />
                    </td>
                    <td className="num">
                      <LevelChange cur={last?.level ?? null} prev={levelAgo(points, 30)} />
                    </td>
                    <td className="num hidden sm:table-cell">{mesos(last?.value)}</td>
                    <td className="num hidden text-[var(--muted)] md:table-cell">{weight ? `${weight}%` : "—"}</td>
                    <td className="hidden sm:table-cell">
                      <Sparkline values={points.slice(-30).map((p) => p.level)} label={`${def.name}, past 30 days`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--muted)]">
          Basket value is the meso total of every priced item in the index. Rebuilt every few hours from the sales history.
        </p>
      </section>
    </div>
  );
}
