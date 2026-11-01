-- Bills recorded on the first look at each Xero company were already there: mark them as history,
-- so the morning brief doesn't report them as new.
UPDATE "invoices" SET "xero_match" = COALESCE("xero_match", '{}'::jsonb) || '{"baseline": true}'::jsonb WHERE "source" = 'xero' AND "created_at" < '2026-11-01T13:00:00Z';
