CREATE TABLE "alerts" (
	"key" text PRIMARY KEY NOT NULL,
	"to_addr" text NOT NULL,
	"subject" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"email_id" text,
	"xero_invoice_id" text,
	"xero_tenant" text,
	"vendor" text NOT NULL,
	"amount" double precision,
	"currency" text,
	"usd_approx" double precision,
	"invoice_number" text,
	"issue_date" text,
	"due_date" text,
	"bill_to" text,
	"kind" text NOT NULL,
	"final_notice" boolean DEFAULT false NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"entity" text,
	"entity_reason" text,
	"quote" text,
	"source_name" text,
	"source_link" text,
	"confidence" integer DEFAULT 0 NOT NULL,
	"fingerprint" text NOT NULL,
	"xero_match" jsonb,
	"status" text DEFAULT 'new' NOT NULL,
	"alerted_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "schedule_items" ALTER COLUMN "status" SET DEFAULT 'new';--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "kinds" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "notes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_items" ADD COLUMN "end_timezone" text;--> statement-breakpoint
ALTER TABLE "schedule_items" ADD COLUMN "date_quote" text;--> statement-breakpoint
ALTER TABLE "schedule_items" ADD COLUMN "family" text;--> statement-breakpoint
ALTER TABLE "schedule_items" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_items" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "schedule_items" ADD COLUMN "duplicate_of" text;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_fp_idx" ON "invoices" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "invoices_received_idx" ON "invoices" USING btree ("received_at");