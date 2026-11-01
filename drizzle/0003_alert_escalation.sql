-- Bills: remember why the last alert went out (so a later final notice can alert again) and when the
-- bill was last seen in any email. Alerts: a claim only counts as sent once Gmail has accepted it.
ALTER TABLE "invoices" ADD COLUMN "alerted_for" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
UPDATE "invoices" SET "last_seen_at" = "received_at" WHERE "last_seen_at" IS NULL;--> statement-breakpoint
UPDATE "invoices" SET "alerted_for" = 'baseline' WHERE "alerted_at" IS NOT NULL AND "alerted_for" IS NULL;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
UPDATE "alerts" SET "delivered_at" = "sent_at" WHERE "delivered_at" IS NULL;
