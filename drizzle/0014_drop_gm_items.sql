-- One-time cleanup: the Dec 12, 2026 client dump marks these GM-only items untradeable, so the
-- bundled catalog no longer includes them (and the seed won't recreate them). Holdings, prices
-- and market data referencing them cascade. Matched by game ID; item names aren't unique.
DELETE FROM "item" WHERE "game_id" IN (
  1002995, -- MapleStory Invincible Hat
  1002996, -- Dr. Lim Hat
  1002997, -- Nemi Hat
  1002998, -- Inkwell Hat
  1002999, -- Wizet Invincible Hat
  1042999, -- Wizet Plain Suit
  1062999, -- Wizet Plain Suit Pants
  1072999, -- Wizet Plain Shoes
  1322999  -- Wizet Secret Agent Suitcase
);
