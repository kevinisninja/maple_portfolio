import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { SyncResult } from "./sync";

export type RunRecord = SyncResult & { at: string };

export type WorldStatus = {
  server: string;
  active: number;
  /** Active items read by the sweep in the last 75 minutes. */
  swept: number;
  /** Active items whose sales have been read at least once. */
  salesRead: number;
  readsDue: number;
  backfillDone: number;
  backfillInProgress: number;
  backfillPages: number;
  /** Oldest sale the backfill has reached. */
  oldestReached: string | null;
  /** Earliest day with stored price history. */
  historyFrom: string | null;
};

/**
 * History backfill progress, weighted by each item's estimated pages back to launch
 * (its weekly sales pace over the days since launch, 150 sales a page), so a busy item
 * counts for what it costs. An item in progress counts the share of the time since
 * launch its backfill has covered.
 */
export type HistoryProgress = {
  pct: number;
  pagesLeft: number;
  items: number;
  itemsDone: number;
  /** Traded items whose sales have been read at least once (the read that starts their backfill). */
  itemsRead: number;
};

export type JobProgress = { all: HistoryProgress; gear: HistoryProgress };

const LAUNCH = "2026-10-06T00:00:00Z";

async function getHistoryProgress(): Promise<JobProgress> {
  const res = await db.execute<Record<string, unknown>>(sql`
    WITH t AS (
      SELECT (i.tab = 'equip' AND coalesce((i.stats ->> 'tuc')::int, 0) > 0) AS gear, m.backfill_done, m.last_sync_at,
        greatest(1, ceil(coalesce(m.sales_7d, 0) / 7.0 * extract(epoch FROM now() - ${LAUNCH}::timestamptz) / 86400 / 150)) AS w,
        CASE WHEN m.backfill_done THEN 1
          WHEN m.backfill_pages = 0 OR m.backfill_oldest_at IS NULL THEN 0
          ELSE least(1, greatest(0, extract(epoch FROM now() - m.backfill_oldest_at) / extract(epoch FROM now() - ${LAUNCH}::timestamptz)))
        END AS p
      FROM market_state m JOIN item i ON i.id = m.item_id
      WHERE i.feed_status = 'active' AND NOT i.hidden AND i.game_id IS NOT NULL
        AND (coalesce(m.sales_7d, 0) > 0 OR m.backfill_pages > 0)
    )
    SELECT g.gear,
      coalesce(sum(t.w * t.p) / nullif(sum(t.w), 0), 1)::float8 AS pct,
      coalesce(sum(t.w * (1 - t.p)), 0)::float8 AS pages_left,
      count(t.*)::int AS items,
      count(t.*) FILTER (WHERE t.backfill_done)::int AS items_done,
      count(t.*) FILTER (WHERE t.last_sync_at IS NOT NULL)::int AS items_read
    FROM (VALUES (false), (true)) AS g(gear)
    LEFT JOIN t ON NOT g.gear OR t.gear
    GROUP BY g.gear
  `);
  const of = (gear: boolean): HistoryProgress => {
    const r = res.rows.find((x) => Boolean(x.gear) === gear) ?? {};
    return {
      pct: Number(r.pct ?? 1),
      pagesLeft: Math.round(Number(r.pages_left ?? 0)),
      items: Number(r.items ?? 0),
      itemsDone: Number(r.items_done ?? 0),
      itemsRead: Number(r.items_read ?? 0),
    };
  };
  return { all: of(false), gear: of(true) };
}

/** Database size and its largest tables (bytes), to watch storage against the Neon plan. */
export type DbSize = { bytes: number; tables: { name: string; bytes: number; rows: number }[] };

async function getDbSize(): Promise<DbSize> {
  const [db_, tables] = await Promise.all([
    db.execute<{ bytes: number }>(sql`SELECT pg_database_size(current_database())::float8 AS bytes`),
    db.execute<{ name: string; bytes: number; rows: number }>(sql`
      SELECT relname AS name, pg_total_relation_size(relid)::float8 AS bytes, n_live_tup::float8 AS rows
      FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 5
    `),
  ]);
  return {
    bytes: Number(db_.rows[0]?.bytes ?? 0),
    tables: tables.rows.map((t) => ({ name: String(t.name), bytes: Number(t.bytes), rows: Number(t.rows) })),
  };
}

/** The market job's recent runs, coverage per world, history progress and database size (admin home-page card). */
export async function getMarketJobStatus(): Promise<{
  runs: RunRecord[];
  worlds: WorldStatus[];
  progress: JobProgress;
  dbSize: DbSize;
  now: number;
}> {
  const [runs, worlds, progress, dbSize] = await Promise.all([
    db.execute<{ value: RunRecord[] | null }>(sql`SELECT value FROM sync_state WHERE key = 'market:runs'`),
    db.execute<Record<string, unknown>>(sql`
      SELECT m.server::text AS server,
        count(*)::int AS active,
        count(*) FILTER (WHERE m.reading_at > now() - interval '75 minutes')::int AS swept,
        count(*) FILTER (WHERE m.last_sync_at IS NOT NULL)::int AS sales_read,
        count(*) FILTER (WHERE m.next_due_at <= now())::int AS reads_due,
        count(*) FILTER (WHERE m.backfill_done)::int AS backfill_done,
        count(*) FILTER (WHERE NOT m.backfill_done AND m.backfill_pages > 0)::int AS backfill_in_progress,
        coalesce(sum(m.backfill_pages), 0)::int AS backfill_pages,
        min(m.backfill_oldest_at)::text AS oldest_reached,
        (SELECT min(day)::text FROM item_price p WHERE p.server = m.server AND p.source LIKE 'mesos.watch%') AS history_from
      FROM market_state m JOIN item i ON i.id = m.item_id
      WHERE i.feed_status = 'active' AND NOT i.hidden
      GROUP BY m.server ORDER BY m.server
    `),
    getHistoryProgress(),
    getDbSize(),
  ]);
  return {
    now: Date.now(),
    progress,
    dbSize,
    runs: runs.rows[0]?.value ?? [],
    worlds: worlds.rows.map((r) => ({
      server: String(r.server),
      active: Number(r.active),
      swept: Number(r.swept),
      salesRead: Number(r.sales_read),
      readsDue: Number(r.reads_due),
      backfillDone: Number(r.backfill_done),
      backfillInProgress: Number(r.backfill_in_progress),
      backfillPages: Number(r.backfill_pages),
      oldestReached: (r.oldest_reached as string | null) ?? null,
      historyFrom: (r.history_from as string | null) ?? null,
    })),
  };
}
