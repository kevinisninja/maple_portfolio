import { runMarketSync } from "@/lib/market/sync";

export const maxDuration = 300;

/**
 * The market job: hourly price sweep, sales reads and history backfill from
 * mesos.watch (see src/lib/market/sync.ts). A GitHub Actions schedule calls it every
 * 15 minutes (.github/workflows/market-sync.yml); each run is capped, and overlapping
 * runs are skipped.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (process.env.PRICE_PROVIDER !== "mesos.watch" || !process.env.MESOS_WATCH_API_KEY) {
    return Response.json({ ok: true, skipped: "PRICE_PROVIDER is not mesos.watch" });
  }
  const result = await runMarketSync();
  return Response.json({ ok: result.errors.length === 0, ...result });
}
