-- "Needs you": every email gets a priority (P1 / P2 / P3), a one-line reason and up to three next steps.
CREATE TABLE IF NOT EXISTS "email_triage" (
	"email_id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"from_addr" text NOT NULL,
	"subject" text NOT NULL,
	"priority" text NOT NULL,
	"needs_you" boolean DEFAULT false NOT NULL,
	"why" text NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"due_date" text,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"draft" text,
	"source" text DEFAULT 'ai' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_triage_status_idx" ON "email_triage" USING btree ("status", "priority");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_triage_thread_idx" ON "email_triage" USING btree ("thread_id");
