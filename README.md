# Maple Portfolio

Track the meso value of your MapleStory Classic items over time. Sign in with Google, list what you own, and see your net worth as a daily stock-style chart. Per-server prices (Windia / Zenith) from mesos.watch, an NX market, and Mystery Fashion Crate market indices.

**Stack:** Next.js 16 (App Router, server actions) · Better Auth (Google sign-in) · Postgres on Neon · Drizzle ORM · Recharts · Tailwind 4 · Vercel Cron

## How it works

| Table | Purpose |
| --- | --- |
| `user`, `session`, `account`, `verification` | Better Auth |
| `profile` | Username, server (Windia default), public/private |
| `item` | Item catalog: game items keyed by `game_id` (seeded from `data/items.json`), plus optional custom items |
| `item_price` | Price per item, per server, per UTC day; `source` is `manual` or the provider ID |
| `holding` | What each user owns |
| `price_refresh` | Feed cache bookkeeping: last fetch attempt, success and error per item and server |
| `portfolio_snapshot` | Each user's total value per day, which drives the portfolio chart |
| `index_point` | Crate index values per server, one row per 15-minute bucket, which drive the index charts |

- **Prices** come from two places, both stored in `item_price` (one row per item, server and UTC day):
  - **Manual:** admins enter them at `/admin/prices`, one at a time or by pasting `Item name, 45m` lines.
  - **Automated feed** (optional): when `PRICE_PROVIDER` is set, prices are cached for 15 minutes. Viewing a portfolio checks its items, and any item fetched more than 15 minutes ago is refetched from the provider (5-second budget; on failure the last known price is shown). Each stale item is claimed atomically in `price_refresh`, so concurrent requests fetch it only once. A failed item is retried after 1 minute.
  - An item without a price today uses its most recent earlier price.
- **Snapshots:** a Vercel Cron job (`vercel.json`, 00:05 UTC) force-refreshes the feed, then creates each day's row for every user. Holding and price changes during the day update that row, so each day ends with its closing value.

### Price providers

The code is in `src/lib/prices/`. A provider implements `PriceProvider` (`types.ts`): `fetchPrices(server, externalIds)` and, optionally, `listItems()`. Catalog items link to provider items through `item.external_id`. Set it on the Prices page, or click **Map catalog to provider by name**. Unmapped items keep manual prices.

| `PRICE_PROVIDER` | Behavior |
| --- | --- |
| *(unset)* | Manual prices only |
| `mock` | Fake prices (60K–20M, mostly 60K–200K) that drift every 15 minutes, for testing the cache |
| `mesos.watch` | Real feed (needs `MESOS_WATCH_API_KEY`). The market job (`src/lib/market/sync.ts`, called every 15 minutes at `/api/cron/market`) sweeps every item's lowest listing (hourly while history backfill runs, then every 30 minutes), reads every traded item's sales at least daily, and backfills sales history to launch. Item pages refresh their item once it's 15 minutes old. The price is the lowest listing. |

## Item catalog

The catalog comes from the game client's datamined item dump (`tools/extract_items.py` output, kept out of git):

```sh
npm run items:build -- <path-to-extracted-items-folder>   # writes data/items.json + public/items/<id>.png
```

Items added after the last full dump can go in `data/item-supplements/<name>/`, using the dump's layout (`<tab>.json` plus `<tab>/icons/<id>.png`). The build merges every supplement over the dump. Delete a supplement once a newer dump includes its items (the Dec 12, 2026 dump covers everything added so far, so there are none right now).

Commit the result. Every deploy runs `scripts/seed-items.mjs` after migrations, which upserts every item by `game_id`; re-running it is safe. Only tradeable items are bundled; untradeable, quest and Cash Shop items are skipped. Admins can **remove** an item from its item page: game items become `hidden` (the seed never un-hides them, so they stay removed across deploys) and leave every portfolio. Custom items are deleted. Restore removed items from the Prices page. Item names are **not** unique (the game reuses some), so code keys on `id` or `game_id`. Imports accept a game ID in place of a name.

## Crate indices

`data/crates.json` holds every Mystery Fashion Crate's official drop table, transcribed from Nexon's probability posts (each crate's `source`). Nexon rewrites the rotating "Mystery Fashion Crate" post every rotation, so earlier rotations come from Wayback Machine copies (`archivedSource`). The post bodies are served as JSON from `https://g.nexonstatic.com/maplestory/cms/v1/general-posts/<id>`.

- **Index value:** the meso sum of every item in a crate.
- **Expected payout:** Σ drop rate × value, which is what one crate pays out on average.
- **NX 100:** the sum of the 100 most valuable distinct items across all crates, re-picked on each reading.

Unpriced items count as zero; the pages show how many items are priced. Index values are stored in `index_point` once per 15-minute bucket whenever an index page is viewed, and by the daily cron. **Generate mock history** on the Prices page also writes 30 days of readings.

Each reward is matched to a game ID by name. Rewards added after the last client dump have `"gameId": null`. Re-running `npm run items:build` on a newer dump, or with a supplement folder, fills them in. Crates and crate rewards are bundled in the catalog even though they're Cash items, because players trade them. Five names exist twice in the client: Founder's White Jeans, Cat Hat, Sailor Outfit and White Label Ring, and Black Friday's Elizabeth Gloves. For these, `gameId` is a best guess and `altGameIds` lists the other ID, so check them in game.

To add a crate, append an entry to `data/crates.json` (rates should sum to 100) and run `npm run items:build` so its items are in the catalog.

## Market indices

`/markets` shows daily indices of whole markets, defined in `data/indices.json` and rebuilt from the sales history (`sale_day`, and `sale_roll_day` for components filtered by stats) into `index_day` by `src/lib/market-indices.ts`:

- **Throwing stars, scrolls, NX shop items, NX 100, level 50 weapons, gloves, crafting materials, top ETC drops.** A component is one or more items, optionally only clean or scrolled copies and only copies with stats in a range (e.g. Work Gloves with 2 crit rate and 5–9 ATT). Its daily price is the median of that day's sales (widened to 3 or 7 days when under 3 sales), and it carries forward on days without sales.
- **Value** is the basket's meso total. **Level** starts at 100 and moves each day by the weighted geometric mean of the components' price changes, over the components priced both days, so items starting or stopping trading don't move it. The NX 100 re-picks its top 100 each day and compares them with the same items the day before.
- **Maple CPI** combines the index levels by the weights in `composite.weights`. Scrolls, NX and stars carry most of the weight.

Every 6 hours at most, after a run, the market job recomputes the last 14 days, since sales arrive up to 4 days late, and leaves older days as stored. A full rebuild from launch (`GET /api/cron/indices` with the cron secret) replaces every index's history. Run it once the sales backfill has finished, and after editing a basket. `?mode=recent` runs the 14-day update by hand.

## Pages

- `/`: landing page and top 10
- `/dashboard`: your holdings, value chart, add/import items, profile settings
- `/items` and `/items/<id>`: catalog search and browse, item detail with price history and stats
- `/indices`, `/indices/<crate>`, `/indices/top-100`: crate indices (see below)
- `/admin/prices`: add items, set daily prices (only for emails in `ADMIN_EMAILS`)

## Setup

1. **Database:** in Vercel, open Project → Storage → Create → Neon Postgres. That sets `DATABASE_URL`. For local dev, copy it into `.env`.
2. **Google OAuth:** in Google Cloud Console, open APIs & Services → Credentials → OAuth client ID (Web application).
   - Authorized redirect URIs: `http://localhost:3000/api/auth/callback/google` and `https://<your-domain>/api/auth/callback/google`
3. **Env vars:** `cp .env.example .env` and fill it in. Add the same values in Vercel → Settings → Environment Variables, with `BETTER_AUTH_URL` set to your production URL.
   ```sh
   openssl rand -base64 32   # BETTER_AUTH_SECRET
   openssl rand -hex 24      # CRON_SECRET
   ```
4. **Migrate and run:**
   ```sh
   npm install
   npm run db:migrate
   npm run dev
   ```
5. Sign in with an email listed in `ADMIN_EMAILS`, go to **Prices**, add items, and set prices.

## Scripts

- `npm run dev` / `build` / `start`
- `npm run db:generate`: create a migration after editing `src/db/schema.ts`
- `npm run db:migrate`: apply migrations
- `npm run db:studio`: browse the database
- `npm run typecheck`
