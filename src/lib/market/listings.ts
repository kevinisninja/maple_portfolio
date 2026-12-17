import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { Server } from "@/lib/servers";
import { MesosWatch, type Listing } from "./client";
import { DAILY_RESERVE } from "./sync";
import type { RollFilter } from "./queries";

/**
 * Admin item pages: what's listed now, with each copy's stats (one market call,
 * kept a few minutes per item and world in this instance). mesos.watch's bulk
 * price only gives the cheapest price of any copy; this says which copy it is.
 */
const TTL_MS = 3 * 60_000;
const cache = new Map<string, { at: number; data: LiveListings }>();

export type LiveListings = { listings: Listing[]; truncated: boolean; fetchedAt: number };

export async function getLiveListings(server: Server, gameId: number): Promise<LiveListings | { error: string }> {
  const key = `${server}|${gameId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  if (process.env.PRICE_PROVIDER !== "mesos.watch" || !process.env.MESOS_WATCH_API_KEY) return { error: "Price feed not configured" };
  // Same guard as on-demand refreshes: leave the day's calls to the market job when they run low.
  const left = await db.execute<{ n: number | null }>(sql`
    SELECT (value ->> 'dailyRemaining')::int AS n FROM sync_state WHERE key = 'market:last-run'
  `);
  const n = left.rows[0]?.n;
  if (n != null && Number(n) <= DAILY_RESERVE * 2) return { error: "Skipped: few API calls left today" };
  try {
    const page = await new MesosWatch(1, { timeoutMs: 5_000 }).listings(server, gameId);
    const data = { listings: page.listings ?? [], truncated: !!page.truncated, fetchedAt: Date.now() };
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Whether a copy's stats fall inside a roll filter (a missing stat is 0). */
export function matchesFilter(stats: Record<string, number> | null, f: RollFilter): boolean {
  const v = (k: string) => stats?.[k] ?? 0;
  return Object.entries(f.min).every(([k, x]) => v(k) >= x) && Object.entries(f.max).every(([k, x]) => v(k) <= x);
}
