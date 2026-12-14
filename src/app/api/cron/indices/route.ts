import { rebuildMarketIndices } from "@/lib/market-indices";

export const maxDuration = 120;

/**
 * Rebuild every market index (data/indices.json) from launch, replacing its stored
 * history: run once the sales backfill has finished, or after changing a basket.
 * ?mode=recent recomputes just the last two weeks, as the market job does every few
 * hours. Same secret as the cron jobs.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const mode = new URL(request.url).searchParams.get("mode") === "recent" ? "recent" : "full";
  const result = await rebuildMarketIndices(mode);
  return Response.json({ ok: true, ...result });
}
