-- One-time reset: bring back every game item an admin had removed. Items the price
-- feed can't price just show as unpriced (and sort after priced items in the catalog).
UPDATE "item" SET "hidden" = false WHERE "hidden" = true;
