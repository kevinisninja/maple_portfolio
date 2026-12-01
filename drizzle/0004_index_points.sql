CREATE TABLE "index_point" (
	"key" text NOT NULL,
	"server" "server" NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"value" bigint NOT NULL,
	"expected" bigint,
	CONSTRAINT "index_point_key_server_at_pk" PRIMARY KEY("key","server","at")
);
