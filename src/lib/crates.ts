import "server-only";
import { after } from "next/server";
import { inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Server } from "@/lib/servers";
import { todayUtc } from "@/lib/dates";
import { latestPrices } from "@/lib/portfolio";
import crateData from "../../data/crates.json";

/**
 * Mystery Fashion Crates and their official reward rates (data/crates.json,
 * transcribed from Nexon's probability posts). Each crate is a "market index":
 *   value            the meso sum of every item in the crate
 *   expected payout  Σ rate × value: what one crate pays out on average
 * plus the NX 100: the sum of the 100 most valuable items across all crates.
 *
 * Index values are recorded in index_point (one row per 15-minute bucket)
 * whenever an index is viewed, which drives the time-range charts.
 */
export type CrateReward = { name: string; rate: number; gameId: number | null; altGameIds?: number[] };
export type Crate = {
  slug: string;
  name: string;
  /** The crate's own item ID. The rotating "Mystery Fashion Crate" reuses one ID across rotations. */
  gameId: number | null;
  /** UTC days the crate was sold, inclusive. */
  availableFrom: string;
  availableUntil: string;
  price: { currency: string; single: number; bundle?: { qty: number; price: number } };
  source: string;
  /** Wayback copy, for rates Nexon has since overwritten in place. */
  archivedSource?: string;
  /** Prep for an announced crate: kept off public pages until `availableFrom`, though the market job already tracks its items. */
  upcoming?: boolean;
  items: CrateReward[];
};

export const CRATES: Crate[] = crateData as Crate[];
export const TOP_N = 100;
export const TOP_KEY = "top-100";
export const crateKey = (slug: string) => `crate:${slug}`;
/** Index points are stored per 15-minute bucket (the price cache TTL). */
export const INDEX_BUCKET_MS = 15 * 60 * 1000;
const HISTORY_DAYS = 30;
/** Sparkline smoothing: average index readings over 8-hour windows (~90 points per 30 days). */
const COARSE_WINDOW_S = 8 * 3600;

export function getCrate(slug: string): Crate | undefined {
  return CRATES.find((c) => c.slug === slug);
}

/** False until an upcoming crate's release day (UTC). Unreleased crates stay off public pages and out of the NX 100. */
export function isReleased(crate: Crate, today = todayUtc()): boolean {
  return !crate.upcoming || crate.availableFrom <= today;
}

/** The crates to show today. */
export function releasedCrates(today = todayUtc()): Crate[] {
  return CRATES.filter((c) => isReleased(c, today));
}

export function isOnSale(crate: Crate, today = todayUtc()): boolean {
  return crate.availableFrom <= today && today <= crate.availableUntil;
}

/** Every crate reward's game ID (deduplicated). */
export function crateGameIds(crates: Crate[] = CRATES): number[] {
  return [...new Set(crates.flatMap((c) => c.items.map((i) => i.gameId)).filter((id): id is number => id != null))];
}

/* ───────────── Measures (pure; also used by the mock backfill) ───────────── */

export type PriceOf = (gameId: number) => number | undefined;
export type CrateMeasures = { value: number; expected: number; priced: number; coverage: number };

/**
 * value = Σ price, expected = Σ rate × price, over the rewards that have a
 * price. `coverage` is the share of the drop table (0–100) that's priced;
 * below 100 both figures undercount.
 */
export function measureCrate(crate: Crate, priceOf: PriceOf): CrateMeasures | null {
  let value = 0;
  let expected = 0;
  let priced = 0;
  let coverage = 0;
  for (const r of crate.items) {
    const p = r.gameId != null ? priceOf(r.gameId) : undefined;
    if (p == null) continue;
    value += p;
    expected += (r.rate / 100) * p;
    priced++;
    coverage += r.rate;
  }
  return priced ? { value, expected: Math.round(expected), priced, coverage } : null;
}

/** NX 100 value: the sum of the TOP_N highest prices among all crate rewards. */
export function measureTop(priceOf: PriceOf, gameIds = crateGameIds(releasedCrates())): number | null {
  const prices = gameIds.map(priceOf).filter((p): p is number => p != null);
  if (!prices.length) return null;
  return prices.sort((a, b) => b - a).slice(0, TOP_N).reduce((s, p) => s + p, 0);
}

/* ───────────── Index history ───────────── */

export type IndexPoint = { t: number; value: number; expected: number | null };

function textArray(values: string[]) {
  return sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`;
}

/**
 * Stored points for these index keys over the last 30 days, oldest first.
 * `coarse` averages each 8-hour window into one point, a smooth line for
 * sparklines. Also returns each key's value as of 24 hours ago, for the day change.
 */
async function loadPoints(server: Server, keys: string[], { coarse = false } = {}) {
  type Row = { key: string; t: number; value: number; expected: number | null };
  const cols = sql`key, (extract(epoch FROM at) * 1000)::float8 AS t, value::float8 AS value, expected::float8 AS expected`;
  const where = sql`server = ${server} AND key = ANY(${textArray(keys)})`;
  // Inlined (not a bind parameter) so the SELECT and GROUP BY expressions match.
  const windowS = sql.raw(String(COARSE_WINDOW_S));
  const window = sql`floor(extract(epoch FROM at) / ${windowS})`;
  const [series, dayAgo] = await Promise.all([
    db.execute<Row>(
      coarse
        ? sql`SELECT key, (${window} * ${windowS} * 1000)::float8 AS t,
                avg(value)::float8 AS value, avg(expected)::float8 AS expected
            FROM index_point WHERE ${where} AND at >= now() - ${`${HISTORY_DAYS} days`}::interval
            GROUP BY key, ${window} ORDER BY t`
        : sql`SELECT ${cols} FROM index_point
            WHERE ${where} AND at >= now() - ${`${HISTORY_DAYS} days`}::interval ORDER BY at`,
    ),
    db.execute<Row>(sql`
      SELECT DISTINCT ON (key) ${cols} FROM index_point
      WHERE ${where} AND at <= now() - interval '24 hours'
      ORDER BY key, at DESC
    `),
  ]);
  const toPoint = (r: Row): IndexPoint => ({
    t: Number(r.t),
    value: Number(r.value),
    expected: r.expected == null ? null : Number(r.expected),
  });
  const byKey = new Map<string, IndexPoint[]>();
  for (const r of series.rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), toPoint(r)]);
  return { byKey, dayAgo: new Map(dayAgo.rows.map((r) => [r.key, toPoint(r)])) };
}

/** Upsert the current values into this 15-minute bucket, after the response is sent. */
function recordPoints(server: Server, points: { key: string; value: number; expected?: number | null }[]) {
  if (!points.length) return;
  after(async () => {
    try {
      await db.execute(sql`
        INSERT INTO index_point (key, server, at, value, expected)
        SELECT x.key, ${server}::server, to_timestamp(floor(extract(epoch FROM now()) / 900) * 900), x.value, x.expected
        FROM jsonb_to_recordset(${JSON.stringify(points)}::jsonb) AS x(key text, value bigint, expected bigint)
        ON CONFLICT (key, server, at) DO UPDATE SET value = EXCLUDED.value, expected = EXCLUDED.expected
      `);
    } catch (err) {
      console.error("[indices] recording index points failed", err);
    }
  });
}

/* ───────────── Loading ───────────── */

/** Catalog rows and current prices (kept fresh by the market job) for a set of game IDs. */
async function loadMarket(server: Server, gameIds: number[]) {
  const catalog = gameIds.length
    ? await db
        .select({ id: schema.item.id, gameId: schema.item.gameId, name: schema.item.name, iconUrl: schema.item.iconUrl })
        .from(schema.item)
        .where(inArray(schema.item.gameId, gameIds))
    : [];
  const current = await latestPrices(server, todayUtc());
  const byGameId = new Map(
    catalog.map((c) => [c.gameId!, { ...c, price: current.get(c.id)?.price, updatedAt: current.get(c.id)?.updatedAt ?? null }]),
  );
  return { byGameId, priceOf: ((gameId) => byGameId.get(gameId)?.price) as PriceOf, asOf: Date.now() };
}

export type IndexRow = CrateReward & {
  itemId: number | null;
  iconUrl: string | null;
  price: number | null;
  /** When the price was last written (ms). */
  updatedAt: number | null;
};

export type CrateIndex = {
  crate: Crate;
  rows: IndexRow[];
  /** Null when no item has a price. */
  now: CrateMeasures | null;
  /** Stored point from ~24 hours ago, for the day change. */
  dayAgo: IndexPoint | null;
  /** Stored points, last 30 days, oldest first. */
  history: IndexPoint[];
  /** When the current prices were read (ms). */
  asOf: number;
};

/**
 * Indices for the given crates on one server (all crates by default).
 * `coarse` thins the history to one point per 4 hours, for sparklines.
 */
export async function getCrateIndices(
  server: Server,
  crates: Crate[] = CRATES,
  { coarse = false }: { coarse?: boolean } = {},
): Promise<CrateIndex[]> {
  crates = crates.filter((c) => c.items.length);
  const [market, points] = await Promise.all([
    loadMarket(server, crateGameIds(crates)),
    loadPoints(server, crates.map((c) => crateKey(c.slug)), { coarse }),
  ]);
  const out = crates.map((crate) => {
    const rows: IndexRow[] = crate.items.map((reward) => {
      const it = reward.gameId != null ? market.byGameId.get(reward.gameId) : undefined;
      const price = it?.price ?? null;
      return {
        ...reward,
        itemId: it?.id ?? null,
        iconUrl: it?.iconUrl ?? null,
        price,
        updatedAt: it?.updatedAt ?? null,
      };
    });
    return {
      crate,
      rows,
      now: measureCrate(crate, market.priceOf),
      dayAgo: points.dayAgo.get(crateKey(crate.slug)) ?? null,
      history: points.byKey.get(crateKey(crate.slug)) ?? [],
      asOf: market.asOf,
    };
  });
  recordPoints(
    server,
    out.flatMap((x) => (x.now ? [{ key: crateKey(x.crate.slug), value: x.now.value, expected: x.now.expected }] : [])),
  );
  return out;
}

export type TopRow = {
  gameId: number;
  itemId: number;
  name: string;
  iconUrl: string | null;
  price: number;
  updatedAt: number | null;
  /** Crates this item drops from. */
  crates: { slug: string; name: string; rate: number }[];
};

export type TopIndex = {
  rows: TopRow[];
  value: number | null;
  dayAgo: IndexPoint | null;
  history: IndexPoint[];
  /** Distinct items across all crates. */
  universe: number;
  /** When the current prices were read (ms). */
  asOf: number;
};

/** The NX 100. Constituents are re-picked from current prices on every reading. */
export async function getTopIndex(server: Server, { coarse = false }: { coarse?: boolean } = {}): Promise<TopIndex> {
  const crates = releasedCrates();
  const gameIds = crateGameIds(crates);
  const [market, points] = await Promise.all([loadMarket(server, gameIds), loadPoints(server, [TOP_KEY], { coarse })]);
  const dropsFrom = new Map<number, TopRow["crates"]>();
  for (const crate of crates) {
    for (const r of crate.items) {
      if (r.gameId != null) dropsFrom.set(r.gameId, [...(dropsFrom.get(r.gameId) ?? []), { slug: crate.slug, name: crate.name, rate: r.rate }]);
    }
  }
  const rows = [...market.byGameId.values()]
    .filter((c): c is typeof c & { price: number } => c.price != null)
    .sort((a, b) => b.price - a.price)
    .slice(0, TOP_N)
    .map((c) => ({ gameId: c.gameId!, itemId: c.id, name: c.name, iconUrl: c.iconUrl, price: c.price, updatedAt: c.updatedAt, crates: dropsFrom.get(c.gameId!) ?? [] }));
  const value = measureTop(market.priceOf, gameIds);
  if (value != null) recordPoints(server, [{ key: TOP_KEY, value }]);
  return {
    rows,
    value,
    dayAgo: points.dayAgo.get(TOP_KEY) ?? null,
    history: points.byKey.get(TOP_KEY) ?? [],
    universe: gameIds.length,
    asOf: market.asOf,
  };
}

/* ───────────── Win / loss odds ───────────── */

export type WinLoss = {
  /** Chance (0–1) that one crate's item is worth more than the crate cost. */
  pWin: number;
  /** Average profit over the winning outcomes (conditional expectation). */
  avgWin: number;
  pLose: number;
  /** Average loss (positive mesos) over the losing outcomes; unpriced items count as worth zero. */
  avgLoss: number;
};

/**
 * Splits one crate's outcomes at its cost. pWin × avgWin − pLose × avgLoss is the
 * expected net (expected payout − cost); this shows how that net is made up.
 * A draw exactly at cost counts as neither a win nor a loss (its odds are left out of both).
 */
export function winLoss(rows: { rate: number; price: number | null }[], cost: number): WinLoss | null {
  const total = rows.reduce((s, r) => s + r.rate, 0);
  if (!total) return null;
  let pWin = 0, win = 0, pLose = 0, loss = 0;
  for (const r of rows) {
    const net = (r.price ?? 0) - cost;
    const p = r.rate / total;
    if (net > 0) {
      pWin += p;
      win += p * net;
    } else if (net < 0) {
      pLose += p;
      loss -= p * net;
    }
  }
  return { pWin, avgWin: pWin ? win / pWin : 0, pLose, avgLoss: pLose ? loss / pLose : 0 };
}

/* ───────────── Price distribution ───────────── */

/** Bucket edges in mesos (log-ish, covering the 60K–20M market). */
const EDGES = [0, 100e3, 150e3, 200e3, 300e3, 500e3, 1e6, 2e6, 5e6, 10e6, Infinity];

export type PriceBucket = { lo: number; hi: number; count: number; rate: number };

/** How many items fall in each price band (and, for crates, their combined drop rate). */
export function priceDistribution(items: { price: number | null; rate?: number }[]): PriceBucket[] {
  const buckets = EDGES.slice(0, -1).map((lo, i) => ({ lo, hi: EDGES[i + 1], count: 0, rate: 0 }));
  for (const it of items) {
    if (it.price == null) continue;
    const b = buckets.find((x) => it.price! >= x.lo && it.price! < x.hi)!;
    b.count++;
    b.rate += it.rate ?? 0;
  }
  return buckets;
}

/* ───────────── Formatting ───────────── */

/** "Oct 28 – Nov 4, 2026" */
export function formatSaleWindow(crate: Crate): string {
  const fmt = (day: string, withYear: boolean) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {}),
      timeZone: "UTC",
    });
  const sameYear = crate.availableFrom.slice(0, 4) === crate.availableUntil.slice(0, 4);
  return `${fmt(crate.availableFrom, !sameYear)} – ${fmt(crate.availableUntil, true)}`;
}

export function formatCratePrice(crate: Crate): string {
  const { currency, single, bundle } = crate.price;
  const one = `${single.toLocaleString("en-US")} ${currency}`;
  return bundle ? `${one} · ${bundle.qty} for ${bundle.price.toLocaleString("en-US")}` : one;
}

/** "2%", "2.5%", "5.75%" */
export function formatRate(rate: number): string {
  return `${Number(rate.toFixed(2))}%`;
}
