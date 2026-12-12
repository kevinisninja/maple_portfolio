import "server-only";
import { unstable_cache } from "next/cache";
import type { Server } from "@/lib/servers";
import { getBigSales, getEquipMarket, getMovers, getScrollMarket } from "./movers";
import { getEquipCharts } from "./roll-chart";

/**
 * Seconds the front page's market widgets are cached. The market job writes every
 * 30 minutes, so a few minutes of staleness costs little and spares the database
 * ~10 queries per page view. Past this age the next view still gets the cached copy
 * while a fresh one loads in the background.
 */
export const HOME_MARKET_TTL = 300;

/** Everything the front page shows for one world that doesn't depend on who's viewing. */
export const getHomeMarket = unstable_cache(
  async (server: Server) => {
    const [movers, scrolls, equips, bigSales] = await Promise.all([
      getMovers(server),
      getScrollMarket(server),
      getEquipMarket(server),
      getBigSales(server),
    ]);
    // Roll charts (two wide columns) for the first two listed gear that have sales to chart.
    const chartMap = await getEquipCharts(server, equips.map((e) => e.itemId));
    const equipCharts = equips.flatMap((e) => chartMap.get(e.itemId) ?? []).slice(0, 2);
    // Plain arrays and objects only: the cache stores the result as JSON.
    return { movers, scrolls, equips, bigSales, equipCharts };
  },
  ["home-market"],
  { revalidate: HOME_MARKET_TTL },
);
