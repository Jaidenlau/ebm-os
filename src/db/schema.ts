import { pgTable, text, timestamp, integer, jsonb, boolean, uniqueIndex, index, doublePrecision } from "drizzle-orm/pg-core";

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

// Ledger: EVERY email in the scanned mailbox gets a row. Nothing is processed off the books.
// status: new -> done | retry (attempts < 3) | failed (gave up, alerted)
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
    status: text("status").default("new").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    error: text("error"),
    // What was found: ["schedule", "invoice", "possible_invoice"]
    kinds: jsonb("kinds").$type<string[]>().default([]).notNull(),
    // Anything we could not fully read (unsupported attachment, too large, truncated). Shown in the brief.
    notes: jsonb("notes").$type<string[]>().default([]).notNull(),
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
  },
  (t) => [index("emails_status_idx").on(t.status), index("emails_received_idx").on(t.receivedAt)],
);

// Dates found in email and documents.
// status: new (found, not yet in calendar) | added | duplicate (already in his own calendar) |
//         superseded (a newer version of the document replaced it) | removed (taken out by hand) | dryrun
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
    endTimezone: text("end_timezone"),
    location: text("location"),
    notes: text("notes"),
    sourceName: text("source_name").notNull(),
    sourceQuote: text("source_quote").notNull(),
    dateQuote: text("date_quote"),
    sourceLink: text("source_link").notNull(),
    confidence: integer("confidence").notNull(),
    fingerprint: text("fingerprint").notNull(),
    family: text("family"), // same document across versions (V1, V2...): newest version wins
    status: text("status").default("new").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    calendarEventId: text("calendar_event_id"),
    calendarId: text("calendar_id"),
    duplicateOf: text("duplicate_of"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }), // Earl said "yes, that's right"
    source: text("source").default("email").notNull(), // email | manual (added by Earl on the site)
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("schedule_items_fp_idx").on(t.fingerprint), index("schedule_items_status_idx").on(t.status)],
);

// Invoices, bills and payment requests: from email (read by AI) and from Xero (new bills).
export const invoices = pgTable(
  "invoices",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(), // email | xero
    emailId: text("email_id"),
    xeroInvoiceId: text("xero_invoice_id"),
    xeroTenant: text("xero_tenant"),
    vendor: text("vendor").notNull(),
    amount: doublePrecision("amount"), // null when we could not read a reliable amount
    currency: text("currency"),
    usdApprox: doublePrecision("usd_approx"),
    invoiceNumber: text("invoice_number"),
    issueDate: text("issue_date"), // YYYY-MM-DD as written
    dueDate: text("due_date"),
    billTo: text("bill_to"),
    kind: text("kind").notNull(), // invoice | bill | payment_request | reminder | statement | receipt | quote
    finalNotice: boolean("final_notice").default(false).notNull(),
    verified: boolean("verified").default(false).notNull(), // amount found word-for-word in the document
    entity: text("entity"), // which company it should go to (suggestion)
    entityReason: text("entity_reason"),
    quote: text("quote"),
    sourceName: text("source_name"),
    sourceLink: text("source_link"),
    confidence: integer("confidence").default(0).notNull(),
    fingerprint: text("fingerprint").notNull(),
    xeroMatch: jsonb("xero_match").$type<{ tenant: string; invoiceId: string; status: string; number?: string; baseline?: boolean } | null>(),
    status: text("status").default("new").notNull(), // new | in_xero | not_in_xero | paid
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    forwardedAt: timestamp("forwarded_at", { withTimezone: true }), // sent to Hubdoc
    forwardedTo: text("forwarded_to"), // which entity's Hubdoc address
    forwardError: text("forward_error"),
    paidAt: timestamp("paid_at", { withTimezone: true }), // Earl marked it paid
    checkedAt: timestamp("checked_at", { withTimezone: true }), // Earl looked at it and it's fine
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }), // Earl said it isn't his / not a bill
    // Why the last alert went out (final | due | large | currency | unreadable), or baseline/twin when none should.
    alertedFor: text("alerted_for"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    // Last time any email mentioned this bill (a reminder or final notice moves it forward).
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("invoices_fp_idx").on(t.fingerprint), index("invoices_received_idx").on(t.receivedAt)],
);

export type AskMeta = { kind: "expiry"; tab: string; part: string; expiry: string } | { kind: "gaps"; sheetId: string };

// What Earl asked his team for, and whether they came back to him.
// status: waiting (no answer yet) | replied (one of them answered in the thread) | done | dropped (not a real request)
export const asks = pgTable(
  "asks",
  {
    id: text("id").primaryKey(),
    source: text("source").default("email").notNull(), // email | manual
    emailId: text("email_id"), // Earl's sent email
    threadId: text("thread_id"),
    subject: text("subject"),
    person: text("person").notNull(), // email of the main person
    people: jsonb("people").$type<string[]>().default([]).notNull(), // everyone it was asked of; an answer from any of them counts
    what: text("what").notNull(),
    quote: text("quote"),
    fromForward: boolean("from_forward").default(false).notNull(), // Earl forwarded an email with no note
    dueDate: text("due_date"),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull(),
    status: text("status").default("waiting").notNull(),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    replyEmailId: text("reply_email_id"),
    replyFrom: text("reply_from"),
    replySnippet: text("reply_snippet"),
    chaseCount: integer("chase_count").default(0).notNull(), // times Earl asked again
    lastChasedAt: timestamp("last_chased_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    fingerprint: text("fingerprint").notNull(),
    // For tasks not from email: { kind: "expiry", tab, part, expiry } or { kind: "gaps" }
    meta: jsonb("meta").$type<AskMeta | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("asks_fp_idx").on(t.fingerprint), index("asks_status_idx").on(t.status), index("asks_thread_idx").on(t.threadId)],
);

// Ledger of Earl's SENT email (separate from the inbox ledger). status: new | retry | done | skipped | failed
export const sentMail = pgTable(
  "sent_mail",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id").notNull(),
    threadId: text("thread_id").notNull(),
    subject: text("subject").default("").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    status: text("status").default("new").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    asks: integer("asks").default(0).notNull(),
    error: text("error"),
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
  },
  (t) => [index("sent_mail_status_idx").on(t.status)],
);

// "Needs you": how much each email needs Earl himself. status: open | done | dismissed | replied (he answered it)
export type TriageAction = { label: string; kind: "reply" | "delegate" | "calendar" | "pay" | "read"; who: string | null };
export const emailTriage = pgTable(
  "email_triage",
  {
    emailId: text("email_id").primaryKey(),
    connectionId: text("connection_id").notNull(),
    threadId: text("thread_id").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    from: text("from_addr").notNull(),
    subject: text("subject").notNull(),
    priority: text("priority").notNull(), // P1 | P2 | P3
    needsYou: boolean("needs_you").default(false).notNull(),
    why: text("why").notNull(),
    actions: jsonb("actions").$type<TriageAction[]>().default([]).notNull(),
    dueDate: text("due_date"),
    status: text("status").default("open").notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    draft: text("draft"), // last reply drafted for him
    source: text("source").default("ai").notNull(), // ai | rule (automated sender, no AI needed)
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("email_triage_status_idx").on(t.status, t.priority), index("email_triage_thread_idx").on(t.threadId)],
);

// Race weekends and tests. status: planned | confirmed | cancelled
export type EventCar = { tab: string; driver: string | null };
export type EventCrew = { email: string; name: string; role: string | null };
export const events = pgTable(
  "events",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    series: text("series"),
    venue: text("venue"),
    startDate: text("start_date").notNull(), // YYYY-MM-DD
    endDate: text("end_date").notNull(),
    cars: jsonb("cars").$type<EventCar[]>().default([]).notNull(),
    crew: jsonb("crew").$type<EventCrew[]>().default([]).notNull(),
    notes: text("notes"),
    status: text("status").default("planned").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("events_start_idx").on(t.startDate)],
);

// Things Earl ticked off ("calendar:<id>", "gcal:<eventId>", "feed:<key>").
export const ticks = pgTable("ticks", {
  key: text("key").primaryKey(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
});

// Small key/value store: watermarks, heartbeats, locks, calendar ids.
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// Every alert ever sent, keyed so the same alert is never sent twice.
export const alerts = pgTable("alerts", {
  key: text("key").primaryKey(),
  to: text("to_addr").notNull(),
  subject: text("subject").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(), // when the send was claimed
  deliveredAt: timestamp("delivered_at", { withTimezone: true }), // when Gmail accepted it; null = not (yet) sent
});

// Simple audit log of everything the system did.
export const activity = pgTable("activity", {
  id: text("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  actor: text("actor").notNull(), // system | earl
  action: text("action").notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
});
