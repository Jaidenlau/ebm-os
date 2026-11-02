-- Bills forwarded to Hubdoc (which creates the draft bill in the right company's Xero).
ALTER TABLE "invoices" ADD COLUMN "forwarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "forwarded_to" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "forward_error" text;
