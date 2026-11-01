import { describe, it, expect, beforeAll } from "vitest";

beforeAll(() => {
  process.env.EBM_TIMEZONE = "Asia/Singapore";
  process.env.INVOICE_ALERT_USD = "10000";
});

import { eventPayload, findDuplicate } from "./calendar";
import { shouldAlert, alertText } from "./invoices";
import { invoiceSignals } from "./ingest";
import { toInstant } from "@/lib/extract";

type Item = Parameters<typeof eventPayload>[0];
const base = {
  id: "i1", emailId: "e1", connectionId: "google:earl", kind: "deadline", endAt: null, endTimezone: null, location: null, notes: null,
  sourceName: "email body", sourceQuote: "Entries close 3 December", dateQuote: "3 December", sourceLink: "https://mail.google.com/x", confidence: 92,
  fingerprint: "fp1", family: null, status: "new", attempts: 0, lastError: null, calendarEventId: null, calendarId: null, duplicateOf: null, decidedAt: null, createdAt: new Date(),
};

describe("calendar event payloads", () => {
  it("all-day deadline in Kuala Lumpur lands on 3 Dec (not 2 Dec)", () => {
    const it2 = { ...base, title: "Entry deadline - Sepang 12H", allDay: true, timezone: "Asia/Kuala_Lumpur", startAt: toInstant("2026-12-03", "Asia/Kuala_Lumpur") } as Item;
    const p = eventPayload(it2, null);
    expect(p.start.date).toBe("2026-12-03");
    expect(p.end.date).toBe("2026-12-04");
  });
  it("hotel stay 4–9 Nov covers check-out day", () => {
    const it2 = { ...base, kind: "travel", title: "Hotel de la Ville Monza", allDay: true, timezone: "Europe/Rome", startAt: toInstant("2026-11-04", "Europe/Rome"), endAt: toInstant("2026-11-09", "Europe/Rome") } as Item;
    const p = eventPayload(it2, null);
    expect(p.start.date).toBe("2026-11-04");
    expect(p.end.date).toBe("2026-11-10");
  });
  it("flight keeps departure and arrival timezones", () => {
    const it2 = { ...base, kind: "travel", title: "Flight BNA-LHR BA222", allDay: false, timezone: "America/Chicago", endTimezone: "Europe/London", startAt: toInstant("2026-11-03T18:40", "America/Chicago"), endAt: toInstant("2026-11-04T08:50", "Europe/London") } as Item;
    const p = eventPayload(it2, null);
    expect(p.start.timeZone).toBe("America/Chicago");
    expect(p.end.timeZone).toBe("Europe/London");
    expect(new Date(p.end.dateTime!).getTime()).toBeGreaterThan(new Date(p.start.dateTime!).getTime());
  });
  it("marks low-confidence items with (check) and carries the dedupe key", () => {
    const it2 = { ...base, title: "Hire car pickup", allDay: false, timezone: "Europe/Rome", startAt: toInstant("2026-11-04T17:25", "Europe/Rome"), confidence: 65 } as Item;
    const p = eventPayload(it2, { subject: "Monza Travel", from: "Grace Rodger <g@x.com>" });
    expect(p.summary.startsWith("(check) ")).toBe(true);
    expect(p.extendedProperties?.private.ebmKey).toBe("fp1");
    expect(p.description).toContain("Monza Travel");
  });
  it("skips events already in his calendar", () => {
    const it2 = { ...base, kind: "travel", title: "Flight LHR-LIN BA570", allDay: false, timezone: "Europe/London", startAt: toInstant("2026-11-04T10:30", "Europe/London") } as Item;
    const own = [{ id: "x", htmlLink: "l", summary: "✈ London → Milan (BA 570)", start: { dateTime: "2026-11-04T10:30:00Z" }, end: { dateTime: "2026-11-04T12:35:00Z" } }];
    expect(findDuplicate(it2, own)).not.toBeNull();
    expect(findDuplicate(it2, [{ ...own[0], summary: "Dentist" }])).toBeNull();
  });
});

const bill = (o: Record<string, unknown>) =>
  ({ kind: "invoice", usdApprox: 500, finalNotice: false, dueDate: null, receivedAt: new Date("2026-11-01T09:00:00Z"), amount: 500, ...o }) as Parameters<typeof shouldAlert>[0];
const now = new Date("2026-11-01T10:00:00Z");

describe("instant alerts", () => {
  it("$500k invoice alerts immediately", () => {
    expect(shouldAlert(bill({ usdApprox: 500000, amount: 500000 }), now)).toEqual({ yes: true, why: "large amount" });
  });
  it("small bill due in 2 days alerts; small bill due in 3 weeks doesn't", () => {
    expect(shouldAlert(bill({ dueDate: "2026-11-03" }), now).yes).toBe(true);
    expect(shouldAlert(bill({ dueDate: "2026-11-22" }), now).yes).toBe(false);
  });
  it("final notice always alerts", () => {
    expect(shouldAlert(bill({ finalNotice: true }), now).yes).toBe(true);
  });
  it("a bill whose amount couldn't be read alerts (never silently small)", () => {
    expect(shouldAlert(bill({ amount: null, usdApprox: null }), now).yes).toBe(true);
  });
  it("receipts and quotes don't alert; old backfill doesn't alert", () => {
    expect(shouldAlert(bill({ kind: "receipt", usdApprox: 900000 }), now).yes).toBe(false);
    expect(shouldAlert(bill({ usdApprox: 900000, receivedAt: new Date("2026-10-20T00:00:00Z") }), now).yes).toBe(false);
  });
  it("alert reads as one plain sentence", () => {
    const t = alertText({ vendor: "Apex Logistics Ltd", amount: 500000, currency: "USD", dueDate: "2026-11-03", finalNotice: false, source: "email", verified: true, kind: "invoice", entity: "EBM Asia", entityReason: "addressed to Earl Bamber Motorsport Asia", billTo: null, xeroTenant: null, sourceLink: "https://mail" } as Parameters<typeof alertText>[0]);
    expect(t.subject).toBe("Bill: Apex Logistics Ltd, USD 500,000, due Tue 3 Nov");
    expect(t.text).toContain("EBM Asia");
  });
});

describe("rules-based second net for bills", () => {
  it("fires on invoice language in several languages and on file names", () => {
    expect(invoiceSignals("Tax Invoice 0042", "", [])).toBe(true);
    expect(invoiceSignals("Hello", "Please find our factura attached", [])).toBe(true);
    expect(invoiceSignals("Docs", "", ["INV-2026-0042.pdf"])).toBe(true);
    expect(invoiceSignals("Monza timetable", "See you Friday", ["Timetable V2.pdf"])).toBe(false);
  });
});
