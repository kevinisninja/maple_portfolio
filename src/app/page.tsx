import Link from "next/link";
import { NxSummary } from "@/components/nx-summary";
import { BigSalesWidget, EquipMarketWidget, MoversWidget, ScrollMarketWidget } from "@/components/market-widgets";
import { ServerTabs } from "@/components/server-tabs";
import { getBigSales, getEquipMarket, getMovers, getScrollMarket } from "@/lib/market/movers";
import { getEquipCharts } from "@/lib/market/roll-chart";
import { resolveServer } from "@/lib/viewer";
import { SERVER_LABELS } from "@/lib/servers";
import { isAdmin } from "@/lib/auth";
import { getMarketJobStatus } from "@/lib/market/status";
import { MarketJobCard } from "@/components/market-job-card";

/** Market overview: NX market, top movers and the scroll market, plus a way into your portfolio. */
export default async function Home(props: PageProps<"/">) {
  const sp = await props.searchParams;
  const serverParam = Array.isArray(sp.server) ? sp.server[0] : sp.server;
  const { server, user } = await resolveServer(serverParam);
  const qs = serverParam ? `?server=${serverParam}` : "";
  const [movers, scrolls, equips, bigSales, job] = await Promise.all([
    getMovers(server),
    getScrollMarket(server),
    getEquipMarket(server),
    getBigSales(server),
    isAdmin(user) ? getMarketJobStatus() : null,
  ]);
  // Roll charts (two wide columns) for the first two listed gear that have sales to chart.
  const chartMap = await getEquipCharts(server, equips.map((e) => e.itemId));
  const equipCharts = equips.flatMap((e) => chartMap.get(e.itemId) ?? []).slice(0, 2);

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">MapleStory Classic market · {SERVER_LABELS[server]}</h1>
          <p className="text-sm text-[var(--muted)]">
            Live Free Market prices from mesos.watch. Track what you own and watch it move like a stock chart.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ServerTabs server={server} base="/" />
          {/* Signed out, the nav already has the sign-in button. */}
          {user && (
            <Link href="/dashboard" className="btn-primary px-4 py-2">
              My portfolio
            </Link>
          )}
        </div>
      </section>

      {job && <MarketJobCard runs={job.runs} worlds={job.worlds} progress={job.progress} dbSize={job.dbSize} now={job.now} />}
      <EquipMarketWidget rows={equips} qs={qs} charts={equipCharts} />
      <NxSummary server={server} />
      <ScrollMarketWidget rows={scrolls} qs={qs} />
      <MoversWidget gainers={movers.gainers} losers={movers.losers} ready={movers.ready} qs={qs} />
      <BigSalesWidget rows={bigSales} qs={qs} />

      <p className="text-center text-sm">
        <Link href={`/indices${qs}`} className="text-[var(--accent)] hover:underline">
          Mystery Fashion Crate indices →
        </Link>
      </p>
    </div>
  );
}
