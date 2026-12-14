CREATE TABLE "index_day" (
	"key" text NOT NULL,
	"server" "server" NOT NULL,
	"day" date NOT NULL,
	"value" bigint,
	"level" double precision NOT NULL,
	"priced" integer NOT NULL,
	"total" integer NOT NULL,
	"sales" integer NOT NULL,
	"parts" jsonb,
	CONSTRAINT "index_day_key_server_day_pk" PRIMARY KEY("key","server","day")
);
