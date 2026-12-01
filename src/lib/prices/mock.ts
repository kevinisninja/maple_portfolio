import type { Server } from "@/lib/servers";
import type { PriceProvider, ProviderItem } from "./types";

/**
 * Fake feed for exercising the cache and the charts without a real API.
 * Enable with PRICE_PROVIDER=mock. Prices are deterministic per item, server
 * and 15-minute bucket, and drift on a slow wave plus noise.
 *
 * Prices stay within 60K–20M and are heavily skewed low: most items sit around
 * 60K–200K and a few percent reach the millions.
 */
export const MOCK_PROVIDER_ID = "mock";
const BUCKET_MS = 15 * 60 * 1000;
export const MOCK_MIN_PRICE = 60_000;
export const MOCK_MAX_PRICE = 20_000_000;
/** Higher = more items near the floor. With 8, ~80% start under 200K and ~3% over 5M. */
const SKEW = 8;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 2 ** 32;
}

export function mockPriceAt(externalId: string, server: Server, timeMs: number): number {
  const bucket = Math.floor(timeMs / BUCKET_MS);
  const days = timeMs / 86_400_000;
  const base = MOCK_MIN_PRICE * (MOCK_MAX_PRICE / MOCK_MIN_PRICE) ** (hash(externalId) ** SKEW);
  const serverSkew = server === "zenith" ? 0.9 + hash(`${externalId}:z`) * 0.2 : 1;
  const trend = (hash(`${externalId}:t`) - 0.45) * 0.004 * (days - 20_700); // slow up/down drift, ~0 near late 2026
  const wave = Math.sin(days / (5 + hash(`${externalId}:w`) * 20) + hash(externalId) * 100) * 0.12;
  const noise = (hash(`${externalId}:${server}:${bucket}`) - 0.5) * 0.04;
  const price = base * serverSkew * (1 + trend + wave + noise);
  return Math.round(Math.min(MOCK_MAX_PRICE, Math.max(MOCK_MIN_PRICE, price)));
}

export function mockProvider(catalog: () => Promise<{ name: string; gameId: number | null }[]>): PriceProvider {
  return {
    id: MOCK_PROVIDER_ID,
    label: "Mock feed (testing)",
    maxBatchSize: 500,

    externalIdForGameId: (gameId) => `mock:${gameId}`,

    async fetchPrices(server, externalIds) {
      const now = Date.now();
      return new Map(externalIds.map((id) => [id, mockPriceAt(id, server, now)]));
    },

    async listItems(): Promise<ProviderItem[]> {
      // Pretend the provider carries every tradeable item in our catalog, keyed by game ID.
      return (await catalog()).map((i) => ({
        externalId: i.gameId != null ? `mock:${i.gameId}` : `mock:${i.name.toLowerCase()}`,
        name: i.name,
        gameId: i.gameId,
      }));
    },
  };
}
