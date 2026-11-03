-- Team tasks that come from somewhere other than email (a car part to renew) carry what they're about.
ALTER TABLE "asks" ADD COLUMN IF NOT EXISTS "meta" jsonb;--> statement-breakpoint
-- Tick boxes: anything Earl has ticked off (a calendar entry, an item in Coming up).
CREATE TABLE IF NOT EXISTS "ticks" (
	"key" text PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
