import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  bigint,
  serial,
  date,
  primaryKey,
  uniqueIndex,
  index,
  pgEnum,
  jsonb,
  doublePrecision,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { DEFAULT_SERVER, SERVERS, type Server } from "@/lib/servers";

/* ───────────── Better Auth tables (shape required by better-auth) ───────────── */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/* ───────────── App tables ───────────── */

export { SERVERS, type Server };
export const serverEnum = pgEnum("server", SERVERS);
export const FEED_STATUSES = ["active", "paused", "untradeable"] as const;
export type FeedStatus = (typeof FEED_STATUSES)[number];
export const feedStatusEnum = pgEnum("feed_status", FEED_STATUSES);

/** One per user; created lazily the first time they open the dashboard. */
export const profile = pgTable("profile", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  username: text("username").notNull().unique(),
  server: serverEnum("server").notNull().default(DEFAULT_SERVER),
  isPublic: boolean("is_public").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Item catalog. Game items are seeded from data/items.json (keyed by game_id);
 * admins can also add custom items (game_id null). Names are NOT unique — the
 * game reuses some — so always key on id/game_id.
 */
export const item = pgTable(
  "item",
  {
    id: serial("id").primaryKey(),
    gameId: integer("game_id").unique(),
    name: text("name").notNull(),
    /** Inventory tab: equip | use | setup | etc | cash | deco */
    tab: text("tab"),
    category: text("category"),
    description: text("description"),
    iconUrl: text("icon_url"),
    /** False for untradeable / quest / cash items; hidden from pickers. */
    tradeable: boolean("tradeable").notNull().default(true),
    /**
     * Removed by an admin. Kept as a tombstone (rather than deleted) so the
     * deploy-time catalog seed doesn't re-add it; the seed never touches this.
     */
    hidden: boolean("hidden").notNull().default(false),
    npcPrice: bigint("npc_price", { mode: "number" }),
    stats: jsonb("stats").$type<Record<string, number>>(),
    /** The price provider's identifier for this item; null = not mapped (manual prices only). */
    externalId: text("external_id").unique(),
    /**
     * Market feed: active = priced hourly; paused = no trades yet (e.g. not released),
     * rechecked daily and re-activated automatically once it trades; untradeable =
     * never fetched. The market job pauses never-traded items and wakes paused ones;
     * untradeable is set by admins / migrations. The catalog seed never touches it.
     */
    feedStatus: feedStatusEnum("feed_status").notNull().default("active"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("item_name_lower_idx").on(sql`lower(${t.name})`), index("item_tab_category_idx").on(t.tab, t.category)],
);

/**
 * Daily price per item per server, in mesos. Entered manually by admins for now;
 * an automated source can write to this same table later. "Current" price is the
 * most recent row on or before a given day.
 */
export const itemPrice = pgTable(
  "item_price",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    price: bigint("price", { mode: "number" }).notNull(),
    source: text("source").notNull().default("manual"),
    /** Sales behind this price (7-day sales for a 7-day median, that day's sales for a sales median). */
    volume: integer("volume"),
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.server, t.day] })],
);

/**
 * Cache bookkeeping for the automated price feed: when each (item, server) was
 * last fetched. A request "claims" stale rows by bumping last_attempt_at, so
 * concurrent requests don't fetch the same item twice.
 */
export const priceRefresh = pgTable(
  "price_refresh",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).notNull(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastError: text("last_error"),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.server] })],
);

/** What a user owns. Valued against their profile's server. */
export const holding = pgTable(
  "holding",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("holding_user_item_idx").on(t.userId, t.itemId)],
);

/** End-of-day (or latest-today) total portfolio value — the "stock chart". */
export const portfolioSnapshot = pgTable(
  "portfolio_snapshot",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    server: serverEnum("server").notNull(),
    totalValue: bigint("total_value", { mode: "number" }).notNull(),
    itemCount: integer("item_count").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.day] }),
    index("snapshot_day_server_idx").on(t.day, t.server),
  ],
);

/**
 * Market index values (crate indices, NX 100) per server, one row per 15-minute
 * bucket. Written when an index is viewed with fresh prices (and by the mock
 * backfill); drives the 1H / 1D / 7D / 30D index charts.
 */
export const indexPoint = pgTable(
  "index_point",
  {
    /** "crate:<slug>" or "top-100". */
    key: text("key").notNull(),
    server: serverEnum("server").notNull(),
    /** Start of the 15-minute bucket. */
    at: timestamp("at", { withTimezone: true }).notNull(),
    value: bigint("value", { mode: "number" }).notNull(),
    /** Crates only: expected payout per crate (Σ rate × price). */
    expected: bigint("expected", { mode: "number" }),
  },
  (t) => [primaryKey({ columns: [t.key, t.server, t.at] })],
);

/* ───────────── Market data (mesos.watch) ───────────── */

/**
 * Hourly market reading per item: the current lowest listing and the 7-day sales
 * median, from the bulk prices call. Kept for READING_RETENTION_DAYS (it's
 * ~120K rows a day); daily history lives in sale_day / item_price.
 */
export const marketReading = pgTable(
  "market_reading",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    /** Start of the hour. */
    at: timestamp("at", { withTimezone: true }).notNull(),
    lowest: bigint("lowest", { mode: "number" }),
    median7d: bigint("median_7d", { mode: "number" }),
    sales7d: integer("sales_7d").notNull(),
    listings: integer("listings").notNull(),
    /** The site's current price at this reading (see marketState.currentPrice). */
    price: bigint("price", { mode: "number" }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.server, t.at] })],
);

/**
 * Daily sales summary per item, from the sales feed. `grade` splits equipment:
 * "clean" = no upgrade slots used, "scrolled" = at least one used; everything
 * else is "all". Rebuilt from whichever page saw the most sales of that day.
 */
export const saleDay = pgTable(
  "sale_day",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    grade: text("grade").notNull(),
    sales: integer("sales").notNull(),
    median: bigint("median", { mode: "number" }).notNull(),
    low: bigint("low", { mode: "number" }).notNull(),
    high: bigint("high", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.server, t.day, t.grade] })],
);

export type RollSummary = { stats: Record<string, number> | null; grade: string; sales: number; median: number; lastAt: number };

/**
 * Per item and world: the latest hourly reading, the latest read of its sales
 * (the price of record), and how far back its history backfill has got.
 */
export const marketState = pgTable(
  "market_state",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    /** Latest hourly reading (also appended to market_reading). */
    readingAt: timestamp("reading_at", { withTimezone: true }),
    lowest: bigint("lowest", { mode: "number" }),
    median7d: bigint("median_7d", { mode: "number" }),
    sales7d: integer("sales_7d"),
    listings: integer("listings"),
    /**
     * The price the site shows: the lowest listing, unless it's more than 3x off the
     * recent sales median (a joke or mistaken listing), then that median.
     */
    currentPrice: bigint("current_price", { mode: "number" }),
    /** Sales read: last time, and when it's due again (sooner for busier items). */
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    nextDueAt: timestamp("next_due_at", { withTimezone: true }).notNull().defaultNow(),
    /** The newest sale stored from reads: the next read pages back to here, so reads never overlap. */
    newestSaleAt: timestamp("newest_sale_at", { withTimezone: true }),
    /** Median of the most recent sales (clean copies for equipment). */
    recentPrice: bigint("recent_price", { mode: "number" }),
    recentScrolled: bigint("recent_scrolled", { mode: "number" }),
    /** Sales the recent price is based on, and the time span they cover (seconds). */
    recentSales: integer("recent_sales"),
    recentSpanS: integer("recent_span_s"),
    /** The most common copies in the latest page of sales, by stats. */
    rolls: jsonb("rolls").$type<RollSummary[]>(),
    /** History backfill: cursor for the next older page; null + backfillDone = finished. */
    backfillBefore: text("backfill_before"),
    backfillPages: integer("backfill_pages").notNull().default(0),
    backfillOldestAt: timestamp("backfill_oldest_at", { withTimezone: true }),
    backfillDone: boolean("backfill_done").notNull().default(false),
    lastError: text("last_error"),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.server] }),
    index("market_state_due_idx").on(t.nextDueAt),
    index("market_state_reading_idx").on(t.readingAt),
  ],
);

/** Small key/value store for the market job: lease, last sweep times, last-seen API budget. */
export const syncState = pgTable("sync_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Equipment only: daily sales summary per distinct copy (identical stats and slots
 * left), so prices of particular rolls, scrolled or clean, can be looked up over
 * time. `rollKey` is the copy's stats as canonical JSON (zero stats dropped, keys
 * sorted, slots included). Built like sale_day: the page that saw most of a day wins.
 */
export const saleRollDay = pgTable(
  "sale_roll_day",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    rollKey: text("roll_key").notNull(),
    stats: jsonb("stats").$type<Record<string, number>>().notNull(),
    grade: text("grade").notNull(),
    sales: integer("sales").notNull(),
    median: bigint("median", { mode: "number" }).notNull(),
    low: bigint("low", { mode: "number" }).notNull(),
    high: bigint("high", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.server, t.day, t.rollKey] })],
);

/**
 * Individual sales at or above BIG_SALE_MIN mesos (see market/sync.ts), with the
 * copy's stats: the "most expensive sales" feed. Kept for 30 days.
 */
export const bigSale = pgTable(
  "big_sale",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    server: serverEnum("server").notNull(),
    soldAt: timestamp("sold_at", { withTimezone: true }).notNull(),
    unitPrice: bigint("unit_price", { mode: "number" }).notNull(),
    quantity: integer("quantity").notNull(),
    stats: jsonb("stats").$type<Record<string, number>>(),
    grade: text("grade").notNull(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.server, t.soldAt, t.unitPrice] }), index("big_sale_recent_idx").on(t.server, t.soldAt)],
);

/* ───────────── Market indices ───────────── */

/** One component's price on an index_day: label → price (null when it has none yet). */
export type IndexParts = Record<string, { price: number | null; sales: number; stale: boolean }>;

/**
 * Daily market indices (data/indices.json), rebuilt from sale_day / sale_roll_day by
 * src/lib/market-indices.ts. `value` is the basket's meso total; `level` is the
 * chained index (100 on the index's first priced day). The composite has no value.
 */
export const indexDay = pgTable(
  "index_day",
  {
    key: text("key").notNull(),
    server: serverEnum("server").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    value: bigint("value", { mode: "number" }),
    level: doublePrecision("level").notNull(),
    /** Components with a price (fresh or carried) out of all components. */
    priced: integer("priced").notNull(),
    total: integer("total").notNull(),
    /** Sales across the components that day. */
    sales: integer("sales").notNull(),
    parts: jsonb("parts").$type<IndexParts>(),
  },
  (t) => [primaryKey({ columns: [t.key, t.server, t.day] })],
);

/* ───────────── Unreleased cosmetics (admin) ───────────── */

/**
 * Cash Shop looks from the client dump that aren't in the item catalog: never a
 * crate reward or seen trading, so likely unreleased. Kept in the database rather
 * than the (public) repo; uploaded by scripts/upload-cosmetics.mjs after an item
 * build, and shown publicly on /cosmetics.
 */
export const cosmetic = pgTable("cosmetic", {
  /** Game item ID. */
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  description: text("description"),
  /** PNG icon, base64. */
  icon: text("icon"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
