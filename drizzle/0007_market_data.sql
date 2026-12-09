CREATE TYPE "public"."feed_status" AS ENUM('active', 'paused', 'untradeable');--> statement-breakpoint
CREATE TABLE "market_reading" (
	"item_id" integer NOT NULL,
	"server" "server" NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"lowest" bigint,
	"median_7d" bigint,
	"sales_7d" integer NOT NULL,
	"listings" integer NOT NULL,
	CONSTRAINT "market_reading_item_id_server_at_pk" PRIMARY KEY("item_id","server","at")
);
--> statement-breakpoint
CREATE TABLE "market_state" (
	"item_id" integer NOT NULL,
	"server" "server" NOT NULL,
	"reading_at" timestamp with time zone,
	"lowest" bigint,
	"median_7d" bigint,
	"sales_7d" integer,
	"listings" integer,
	"last_sync_at" timestamp with time zone,
	"next_due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recent_price" bigint,
	"recent_scrolled" bigint,
	"recent_sales" integer,
	"recent_span_s" integer,
	"rolls" jsonb,
	"backfill_before" text,
	"backfill_pages" integer DEFAULT 0 NOT NULL,
	"backfill_oldest_at" timestamp with time zone,
	"backfill_done" boolean DEFAULT false NOT NULL,
	"last_error" text,
	CONSTRAINT "market_state_item_id_server_pk" PRIMARY KEY("item_id","server")
);
--> statement-breakpoint
CREATE TABLE "sale_day" (
	"item_id" integer NOT NULL,
	"server" "server" NOT NULL,
	"day" date NOT NULL,
	"grade" text NOT NULL,
	"sales" integer NOT NULL,
	"median" bigint NOT NULL,
	"low" bigint NOT NULL,
	"high" bigint NOT NULL,
	CONSTRAINT "sale_day_item_id_server_day_grade_pk" PRIMARY KEY("item_id","server","day","grade")
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "item" ADD COLUMN "feed_status" "feed_status" DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "market_reading" ADD CONSTRAINT "market_reading_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_state" ADD CONSTRAINT "market_state_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_day" ADD CONSTRAINT "sale_day_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_state_due_idx" ON "market_state" USING btree ("next_due_at");--> statement-breakpoint
CREATE INDEX "market_state_reading_idx" ON "market_state" USING btree ("reading_at");