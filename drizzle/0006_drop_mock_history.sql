-- One-time cleanup when switching from the mock feed to mesos.watch: everything the
-- mock feed produced is fake. Manually entered prices are kept.
DELETE FROM "item_price" WHERE "source" = 'mock';--> statement-breakpoint
-- Index readings and portfolio snapshots were computed from mock prices.
DELETE FROM "index_point";--> statement-breakpoint
DELETE FROM "portfolio_snapshot";--> statement-breakpoint
-- Forget fetch bookkeeping so every item is fetched from the real feed right away.
DELETE FROM "price_refresh";
