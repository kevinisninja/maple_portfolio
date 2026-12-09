-- Before 0009, the market job labeled sales-median history rows "mesos.watch" (now
-- the label for 7-day medians) and didn't record volume. Relabel past rows that match
-- that day's sales median (clean copies for equipment) and fill in their volume.
UPDATE "item_price" p SET "source" = 'mesos.watch:sales', "volume" = sd."sales"
FROM "sale_day" sd, "item" i
WHERE p."source" = 'mesos.watch' AND p."volume" IS NULL AND p."day" < current_date
  AND i."id" = p."item_id"
  AND sd."item_id" = p."item_id" AND sd."server" = p."server" AND sd."day" = p."day" AND sd."median" = p."price"
  AND sd."grade" = CASE WHEN coalesce((i."stats" ->> 'tuc')::int, 0) > 0 THEN 'clean' ELSE 'all' END;
