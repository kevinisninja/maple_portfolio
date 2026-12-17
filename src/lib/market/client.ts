import "server-only";
import type { Server } from "@/lib/servers";

/**
 * Minimal mesos.watch API client (https://mesos.watch/api) with a per-run call
 * budget. Every market call counts toward the account's daily limit (Tycoon plus
 * API packs, read from the answer headers), shared by all tokens; there is also a
 * 60-a-minute limit per token, which the job paces itself under (`minGapMs`) so
 * on-demand refreshes from item pages still fit beside it.
 */
const BASE_URL = process.env.MESOS_WATCH_BASE_URL ?? "https://api.mesos.watch";

export type Stats = Record<string, number>;

export type PricesItem = {
  item_id: number;
  typical: number | null;
  sales: number;
  listings: number;
  cheapest_unit: number | null;
};

export type Sale = {
  sold_at: number;
  unit_price: number;
  quantity: number;
  stats: Stats | null;
};

export type Listing = {
  shop_id: string;
  channel: number;
  room: number;
  owner: string;
  unit_price: number;
  bundles: number;
  stats: Stats | null;
  listed_at: number;
  seen_at: number;
};

export type ListingsPage = { listings: Listing[]; truncated: boolean; next_after: string | number | null };

export type SalesPage = { sales: Sale[]; next_before: string | number | null; truncated?: boolean };

/** Thrown when the run's call budget is spent or the API asks us to back off. */
export class BudgetExhausted extends Error {}

export class MesosWatch {
  calls = 0;
  /** Market calls the account has left today, and its daily limit, from the last answer's headers. */
  dailyRemaining: number | null = null;
  dailyLimit: number | null = null;
  private stopped = false;
  private lastCallAt = 0;
  private readonly key = process.env.MESOS_WATCH_API_KEY;

  constructor(
    private readonly maxCalls: number,
    /**
     * minGapMs: pace calls at least this far apart. timeoutMs: per call. deadline: no
     * calls after this time (ms). waitOn429: wait out a 429 (up to this many seconds
     * of Retry-After) and retry once, instead of ending the run.
     */
    private readonly opts: { minGapMs?: number; timeoutMs?: number; deadline?: number; waitOn429?: number } = {},
  ) {
    if (!this.key) throw new Error("MESOS_WATCH_API_KEY is not set");
  }

  /** Calls this instance may still make: its budget, and none once past its wall-clock deadline. */
  get left() {
    if (this.stopped || (this.opts.deadline != null && Date.now() >= this.opts.deadline)) return 0;
    return this.maxCalls - this.calls;
  }

  private async get<T>(path: string, params: Record<string, string | number | undefined>, retried = false): Promise<T> {
    if (this.left <= 0) throw new BudgetExhausted("Run call budget spent");
    const url = new URL(path, BASE_URL);
    for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, String(v));
    const gap = (this.opts.minGapMs ?? 0) - (Date.now() - this.lastCallAt);
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    this.calls++;
    this.lastCallAt = Date.now();
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      headers: { Accept: "application/json", Authorization: `Bearer ${this.key}` },
    });
    const daily = res.headers.get("x-ratelimit-daily-remaining");
    if (daily != null && Number.isFinite(Number(daily))) this.dailyRemaining = Number(daily);
    const limit = res.headers.get("x-ratelimit-daily-limit");
    if (limit != null && Number.isFinite(Number(limit))) this.dailyLimit = Number(limit);
    if (res.status === 429) {
      // Over the 60-a-minute limit (e.g. a run starting right after another): wait it out once.
      const wait = Number(res.headers.get("retry-after") ?? res.headers.get("x-ratelimit-reset"));
      if (!retried && this.opts.waitOn429 && Number.isFinite(wait) && wait <= this.opts.waitOn429) {
        await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
        return this.get<T>(path, params, true);
      }
      this.stopped = true;
      throw new BudgetExhausted(`mesos.watch 429 (retry after ${res.headers.get("retry-after")}s)`);
    }
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const body = (await res.json()) as { error?: string; message?: string };
        detail = [body.error, body.message].filter(Boolean).join(": ") || detail;
      } catch {}
      throw new Error(`mesos.watch ${res.status} ${detail} for ${url.pathname}`);
    }
    return res.json() as Promise<T>;
  }

  /** Bulk summary, up to 60 game item IDs. */
  async prices(server: Server, ids: number[], days: 7 | 30 = 7): Promise<PricesItem[]> {
    const data = await this.get<{ items: PricesItem[] }>("/v1/prices", { ids: ids.join(","), world: server, days });
    return data.items ?? [];
  }

  /** One page (≤150) of an item's listings in open shops (seen in the last day), cheapest first. */
  async listings(server: Server, gameId: number, { limit = 150, after }: { limit?: number; after?: string | null } = {}) {
    return this.get<ListingsPage>(`/v1/items/${gameId}/listings`, { world: server, limit, after: after ?? undefined });
  }

  /** One page (≤150) of an item's sales, newest first. */
  async sales(server: Server, gameId: number, { days = 7, before }: { days?: number; before?: string | null } = {}) {
    const page = await this.get<SalesPage>(`/v1/items/${gameId}/sales`, { world: server, days, limit: 150, before: before ?? undefined });
    // unit_price is total / quantity, so stack sales can be fractional (9999.67, 0.1);
    // prices are stored as whole mesos (bigint), which a fraction fails to insert into.
    // At least 1, so cheap stacks don't read as free.
    for (const s of page.sales ?? []) s.unit_price = Math.max(1, Math.round(s.unit_price));
    return page;
  }
}
