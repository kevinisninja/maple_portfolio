CREATE TABLE "big_sale" (
	"item_id" integer NOT NULL,
	"server" "server" NOT NULL,
	"sold_at" timestamp with time zone NOT NULL,
	"unit_price" bigint NOT NULL,
	"quantity" integer NOT NULL,
	"stats" jsonb,
	"grade" text NOT NULL,
	CONSTRAINT "big_sale_item_id_server_sold_at_unit_price_pk" PRIMARY KEY("item_id","server","sold_at","unit_price")
);
--> statement-breakpoint
ALTER TABLE "big_sale" ADD CONSTRAINT "big_sale_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "big_sale_recent_idx" ON "big_sale" USING btree ("server","sold_at");