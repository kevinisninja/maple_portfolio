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

/** The market job's recent runs and coverage per world (admin home-page card). */
export async function getMarketJobStatus(): Promise<{ runs: RunRecord[]; worlds: WorldStatus[]; now: number }> {
  const [runs, worlds] = await Promise.all([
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
  ]);
  return {
    now: Date.now(),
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
