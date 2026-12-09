import { db, schema } from "@/db";
import { refreshSnapshots } from "@/lib/portfolio";
import { getCrateIndices, getTopIndex } from "@/lib/crates";
import { ensureFreshPrices } from "@/lib/prices/cache";
import { todayUtc } from "@/lib/dates";
import { SERVERS } from "@/lib/servers";

export const maxDuration = 60;

/**
 * Runs daily via Vercel Cron (see vercel.json). Starts each new day's snapshot row
 * for every user, carrying forward the latest known prices. Later the same day,
 * holding/price edits keep that row up to date.
 *
 * If a price provider is configured, every held item is refreshed first so
 * each day starts from a fresh price. Also records a reading for every crate
 * index, so index charts have a point each day even without visitors.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // Prices come from the market job (api/cron/market); with another provider, refresh held items first.
  let prices: Record<string, unknown> = {};
  if (process.env.PRICE_PROVIDER !== "mesos.watch") {
    const held = (await db.selectDistinct({ id: schema.holding.itemId }).from(schema.holding)).map((h) => h.id);
    const r = await Promise.all(SERVERS.map((s) => ensureFreshPrices(s, held, { force: true, timeoutMs: 45_000 })));
    prices = Object.fromEntries(SERVERS.map((s, i) => [s, r[i]]));
  }
  await refreshSnapshots();
  await Promise.all(SERVERS.map((s) => Promise.all([getCrateIndices(s), getTopIndex(s)])));
  return Response.json({ ok: true, day: todayUtc(), prices });
}
