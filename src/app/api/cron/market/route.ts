import { after } from "next/server";
import { runMarketSync } from "@/lib/market/sync";

export const maxDuration = 300;

/**
 * The market job: hourly price sweep, sales reads and history backfill from
 * mesos.watch (see src/lib/market/sync.ts). Called every 15 minutes by
 * cron-job.org and, as a backup, a GitHub Actions schedule
 * (.github/workflows/market-sync.yml). Each run is capped, and a run that starts
 * while another is in progress is skipped, so both callers are safe together.
 *
 * ?background=1 answers at once and runs the job after the response, for callers
 * with short timeouts (cron-job.org gives up after ~30s; a run takes ~1 minute).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (process.env.PRICE_PROVIDER !== "mesos.watch" || !process.env.MESOS_WATCH_API_KEY) {
    return Response.json({ ok: true, skipped: "PRICE_PROVIDER is not mesos.watch" });
  }
  if (new URL(request.url).searchParams.get("background") === "1") {
    after(async () => {
      const r = await runMarketSync();
      console.log("[market] background run", JSON.stringify(r));
    });
    return Response.json({ ok: true, started: true });
  }
  const result = await runMarketSync();
  return Response.json({ ok: result.errors.length === 0, ...result });
}
