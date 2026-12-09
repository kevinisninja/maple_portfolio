import "server-only";
import type { Server } from "@/lib/servers";
import type { PriceProvider } from "./types";

/**
 * mesos.watch adapter (https://mesos.watch/api). Needs a Merchant or Tycoon
 * token in MESOS_WATCH_API_KEY; Zenith needs Tycoon.
 *
 * Uses GET /v1/prices, up to 60 game item IDs per call. The price is `typical`:
 * the 30-day median per piece, what the site itself shows. It's null for equips
 * whose copies sell at different prices (stat rolls), so those stay unpriced;
 * NX looks (crate rewards) sell as one copy and do get a price.
 *
 * Limits: 60 calls a minute per token, and a daily cap of market calls per
 * account (1,000 Merchant, 5,000 Tycoon). Prices update on their side at most
 * every 30 minutes.
 */
export const IMPLEMENTED = true;

const BASE_URL = process.env.MESOS_WATCH_BASE_URL ?? "https://api.mesos.watch";
const MAX_IDS = 60;
/** Warn in the logs when the account's daily market calls run this low. */
const LOW_DAILY_REMAINING = 250;

type PricesAnswer = {
  world: string;
  maintenance?: boolean;
  items: { item_id: number; typical: number | null }[];
};

async function request<T>(path: string, params: Record<string, string>, signal: AbortSignal): Promise<T> {
  const key = process.env.MESOS_WATCH_API_KEY;
  if (!key) throw new Error("MESOS_WATCH_API_KEY is not set");
  const url = new URL(path.replace(/^\//, ""), BASE_URL.endsWith("/") ? BASE_URL : `${BASE_URL}/`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    signal,
    cache: "no-store",
    headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
  });

  const dailyLeft = Number(res.headers.get("x-ratelimit-daily-remaining"));
  if (res.headers.has("x-ratelimit-daily-remaining") && dailyLeft < LOW_DAILY_REMAINING) {
    console.warn(`[prices] mesos.watch: ${dailyLeft} market calls left today`);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      detail = [body.error, body.message].filter(Boolean).join(": ") || detail;
    } catch {}
    const retry = res.headers.get("retry-after");
    throw new Error(`mesos.watch ${res.status} ${detail}${retry ? ` (retry after ${retry}s)` : ""}`);
  }
  return res.json() as Promise<T>;
}

export const mesosWatchProvider: PriceProvider = {
  id: "mesos.watch",
  label: "mesos.watch",
  maxBatchSize: MAX_IDS,

  // mesos.watch uses the game's own item IDs.
  externalIdForGameId: (gameId) => String(gameId),

  async fetchPrices(server: Server, externalIds, signal) {
    const data = await request<PricesAnswer>("/v1/prices", { ids: externalIds.join(","), world: server }, signal);
    const out = new Map<string, number | null>();
    for (const i of data.items ?? []) out.set(String(i.item_id), i.typical);
    return out;
  },
};
