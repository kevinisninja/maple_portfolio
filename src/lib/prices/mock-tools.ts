import "server-only";
import { eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { SERVERS } from "@/lib/servers";
import { shiftDay, todayUtc } from "@/lib/dates";
import { refreshSnapshots } from "@/lib/portfolio";
import { CRATES, crateGameIds, crateKey, INDEX_BUCKET_MS, measureCrate, measureTop, TOP_KEY } from "@/lib/crates";
import { MOCK_PROVIDER_ID, mockPriceAt } from "./mock";

/**
 * Testing only: write `days` of past mock prices for every mapped item that
 * someone holds or that drops from a Mystery Fashion Crate, plus 30 days of
 * 15-minute index readings for the crate indices, then rebuild past snapshots from users' *current* holdings, so charts have shape.
 * Never overwrites existing (e.g. manual) price rows.
 */
export async function backfillMockHistory(days = 90) {
  const today = todayUtc();
  // Only held and crate items: the whole catalog would be ~900K rows for nothing.
  const cols = { id: schema.item.id, externalId: schema.item.externalId, gameId: schema.item.gameId };
  const priceable = or(isNotNull(schema.item.externalId), isNotNull(schema.item.gameId));
  const [held, crateItems] = await Promise.all([
    db
      .selectDistinct(cols)
      .from(schema.item)
      .innerJoin(schema.holding, eq(schema.holding.itemId, schema.item.id))
      .where(priceable),
    db.select(cols).from(schema.item).where(inArray(schema.item.gameId, crateGameIds())),
  ]);
  const byId = new Map([...held, ...crateItems].map((h) => [h.id, h]));
  const mapped = [...byId.values()].map((h) => ({ id: h.id, externalId: h.externalId ?? `mock:${h.gameId}` }));

  const rows = [];
  for (const server of SERVERS) {
    for (let d = days; d >= 1; d--) {
      const day = shiftDay(today, -d);
      const at = Date.parse(`${day}T23:45:00Z`);
      for (const m of mapped) {
        rows.push({ itemId: m.id, server, day, price: mockPriceAt(m.externalId, server, at), source: MOCK_PROVIDER_ID });
      }
    }
  }
  for (let i = 0; i < rows.length; i += 1000) {
    await db.insert(schema.itemPrice).values(rows.slice(i, i + 1000)).onConflictDoNothing();
  }
  for (let d = days; d >= 1; d--) await refreshSnapshots({ day: shiftDay(today, -d) });
  await refreshSnapshots();
  const indexRows = await backfillMockIndices(
    new Map(crateItems.map((c) => [c.gameId!, c.externalId ?? `mock:${c.gameId}`])),
  );
  return { items: mapped.length, priceRows: rows.length, indexRows };
}

/** 30 days of index readings, one per 15-minute bucket, computed from mock prices at each bucket. */
async function backfillMockIndices(externalIdByGameId: Map<number, string>, days = 30) {
  const gameIds = crateGameIds();
  const end = Math.floor(Date.now() / INDEX_BUCKET_MS) * INDEX_BUCKET_MS; // the live bucket is written on view
  const rows: { key: string; server: string; at: string; value: number; expected: number | null }[] = [];
  for (const server of SERVERS) {
    for (let t = end - days * 86_400_000; t < end; t += INDEX_BUCKET_MS) {
      const cache = new Map<number, number>();
      const priceOf = (gameId: number) => {
        const ext = externalIdByGameId.get(gameId);
        if (ext == null) return undefined;
        if (!cache.has(gameId)) cache.set(gameId, mockPriceAt(ext, server, t + INDEX_BUCKET_MS - 1));
        return cache.get(gameId);
      };
      const at = new Date(t).toISOString();
      for (const crate of CRATES) {
        const m = measureCrate(crate, priceOf);
        if (m) rows.push({ key: crateKey(crate.slug), server, at, value: m.value, expected: m.expected });
      }
      const top = measureTop(priceOf, gameIds);
      if (top != null) rows.push({ key: TOP_KEY, server, at, value: top, expected: null });
    }
  }
  for (let i = 0; i < rows.length; i += 5000) {
    await db.execute(sql`
      INSERT INTO index_point (key, server, at, value, expected)
      SELECT key, server::server, at, value, expected
      FROM jsonb_to_recordset(${JSON.stringify(rows.slice(i, i + 5000))}::jsonb)
        AS x(key text, server text, at timestamptz, value bigint, expected bigint)
      ON CONFLICT (key, server, at) DO UPDATE SET value = EXCLUDED.value, expected = EXCLUDED.expected
    `);
  }
  return rows.length;
}

/** Remove all mock prices, every past snapshot (keeps today's, recomputed) and all index readings. */
export async function clearMockData() {
  const deleted = await db
    .delete(schema.itemPrice)
    .where(eq(schema.itemPrice.source, MOCK_PROVIDER_ID))
    .returning({ id: schema.itemPrice.itemId });
  await db.delete(schema.portfolioSnapshot).where(lt(schema.portfolioSnapshot.day, todayUtc()));
  await db.execute(sql`DELETE FROM price_refresh`);
  await db.delete(schema.indexPoint);
  await refreshSnapshots();
  return { priceRows: deleted.length };
}
