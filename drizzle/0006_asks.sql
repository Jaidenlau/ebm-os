-- What Earl asked his team for (read from his sent email, or added by hand) and whether they answered.
CREATE TABLE IF NOT EXISTS "asks" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text DEFAULT 'email' NOT NULL,
	"email_id" text,
	"thread_id" text,
	"subject" text,
	"person" text NOT NULL,
	"people" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"what" text NOT NULL,
	"quote" text,
	"from_forward" boolean DEFAULT false NOT NULL,
	"due_date" text,
	"asked_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"replied_at" timestamp with time zone,
	"reply_email_id" text,
	"reply_from" text,
	"reply_snippet" text,
	"chase_count" integer DEFAULT 0 NOT NULL,
	"last_chased_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "asks_fp_idx" ON "asks" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "asks_status_idx" ON "asks" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "asks_thread_idx" ON "asks" USING btree ("thread_id");--> statement-breakpoint
-- Ledger of Earl's sent email: every message is looked at once (skipped when it didn't go to staff).
CREATE TABLE IF NOT EXISTS "sent_mail" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"asks" integer DEFAULT 0 NOT NULL,
	"error" text,
	"scanned_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sent_mail_status_idx" ON "sent_mail" USING btree ("status");
