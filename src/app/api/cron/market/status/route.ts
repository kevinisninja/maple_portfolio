import { getMarketJobStatus } from "@/lib/market/status";

/**
 * The admin job card's data as JSON (recent runs, coverage per world, history
 * progress), for checking on the market job from outside the site. Same secret as
 * the job route.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const status = await getMarketJobStatus();
  return Response.json({ ...status, runs: status.runs.slice(0, 8) });
}
