CREATE TABLE "sale_roll_day" (
	"item_id" integer NOT NULL,
	"server" "server" NOT NULL,
	"day" date NOT NULL,
	"roll_key" text NOT NULL,
	"stats" jsonb NOT NULL,
	"grade" text NOT NULL,
	"sales" integer NOT NULL,
	"median" bigint NOT NULL,
	"low" bigint NOT NULL,
	"high" bigint NOT NULL,
	CONSTRAINT "sale_roll_day_item_id_server_day_roll_key_pk" PRIMARY KEY("item_id","server","day","roll_key")
);
--> statement-breakpoint
ALTER TABLE "item_price" ADD COLUMN "volume" integer;--> statement-breakpoint
ALTER TABLE "sale_roll_day" ADD CONSTRAINT "sale_roll_day_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;