ALTER TABLE "market_state" ADD COLUMN "newest_sale_at" timestamp with time zone;--> statement-breakpoint
-- History backfill now goes back to launch for every item: reopen backfills the old
-- page caps (and Windia's 30-day floor) marked finished while a cursor was left.
UPDATE "market_state" SET "backfill_done" = false
WHERE "backfill_done" AND "backfill_before" IS NOT NULL
  AND ("backfill_oldest_at" IS NULL OR "backfill_oldest_at" >= '2026-10-06T00:00:00Z');
