import "server-only";
import type { Server } from "@/lib/servers";

/**
 * Minimal mesos.watch API client (https://mesos.watch/api) with a per-run call
 * budget. Every market call counts toward the account's daily limit (5,000 on
 * Tycoon), shared by all tokens; there is also a 60-a-minute limit per token.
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

export type SalesPage = { sales: Sale[]; next_before: string | number | null; truncated?: boolean };

/** Thrown when the run's call budget is spent or the API asks us to back off. */
export class BudgetExhausted extends Error {}

export class MesosWatch {
  calls = 0;
  /** Market calls the account has left today, from the last answer's headers. */
  dailyRemaining: number | null = null;
  private stopped = false;

  constructor(
    private readonly maxCalls: number,
    private readonly key = process.env.MESOS_WATCH_API_KEY,
  ) {
    if (!key) throw new Error("MESOS_WATCH_API_KEY is not set");
  }

  get left() {
    return this.stopped ? 0 : this.maxCalls - this.calls;
  }

  private async get<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
    if (this.left <= 0) throw new BudgetExhausted("Run call budget spent");
    const url = new URL(path, BASE_URL);
    for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, String(v));
    this.calls++;
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json", Authorization: `Bearer ${this.key}` },
    });
    const daily = res.headers.get("x-ratelimit-daily-remaining");
    if (daily != null && Number.isFinite(Number(daily))) this.dailyRemaining = Number(daily);
    if (res.status === 429) {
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

  /** One page (≤150) of an item's sales, newest first. */
  async sales(server: Server, gameId: number, { days = 7, before }: { days?: number; before?: string | null } = {}) {
    return this.get<SalesPage>(`/v1/items/${gameId}/sales`, { world: server, days, limit: 150, before: before ?? undefined });
  }
}
