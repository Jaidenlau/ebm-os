import { pgTable, text, timestamp, integer, jsonb, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";

// Connected accounts: Google (per mailbox), Xero (per company), HHDM.
export const connections = pgTable(
  "connections",
  {
    id: text("id").primaryKey(), // e.g. google:earlbambermotorsport@gmail.com, xero:<tenantId>, hhdm
    provider: text("provider").notNull(), // google | xero | hhdm
    label: text("label").notNull(), // human name shown in the dashboard
    secret: text("secret").notNull(), // encrypted JSON: refresh_token etc.
    meta: jsonb("meta").$type<Record<string, unknown>>().default({}).notNull(),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("connections_provider_idx").on(t.provider)],
);

// Every email we have looked at, so we never process the same one twice.
export const emails = pgTable(
  "emails",
  {
    id: text("id").primaryKey(), // gmail message id
    connectionId: text("connection_id").notNull(),
    threadId: text("thread_id").notNull(),
    from: text("from_addr").notNull(),
    subject: text("subject").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    snippet: text("snippet").default("").notNull(),
    attachments: jsonb("attachments").$type<{ id: string; name: string; mime: string; size: number }[]>().default([]).notNull(),
    status: text("status").default("new").notNull(), // new | scanned | skipped | error
    error: text("error"),
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
  },
  (t) => [index("emails_status_idx").on(t.status), index("emails_received_idx").on(t.receivedAt)],
);

// Schedule items pulled out of emails and PDFs. Earl confirms each one.
export const scheduleItems = pgTable(
  "schedule_items",
  {
    id: text("id").primaryKey(),
    emailId: text("email_id").notNull(),
    connectionId: text("connection_id").notNull(),
    title: text("title").notNull(),
    kind: text("kind").notNull(), // session | travel | deadline | meeting | other
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }),
    allDay: boolean("all_day").default(false).notNull(),
    timezone: text("timezone").notNull(),
    location: text("location"),
    notes: text("notes"),
    // Exactly where this came from, so Earl can check in one tap.
    sourceName: text("source_name").notNull(), // "email body" or attachment file name
    sourceQuote: text("source_quote").notNull(), // verbatim text the item was read from
    sourceLink: text("source_link").notNull(), // Gmail deep link
    confidence: integer("confidence").notNull(), // 0-100
    fingerprint: text("fingerprint").notNull(), // for de-duplication
    status: text("status").default("pending").notNull(), // pending | confirmed | rejected
    calendarEventId: text("calendar_event_id"),
    calendarId: text("calendar_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("schedule_items_fp_idx").on(t.fingerprint), index("schedule_items_status_idx").on(t.status)],
);

// Simple audit log of everything the system did.
export const activity = pgTable("activity", {
  id: text("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  actor: text("actor").notNull(), // system | earl
  action: text("action").notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
});
