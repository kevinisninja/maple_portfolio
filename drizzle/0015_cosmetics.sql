CREATE TABLE "cosmetic" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"description" text,
	"icon" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
