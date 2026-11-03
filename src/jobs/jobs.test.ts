import { describe, it, expect, beforeAll } from "vitest";

beforeAll(() => {
  process.env.EBM_TIMEZONE = "Asia/Singapore";
  process.env.INVOICE_ALERT_USD = "10000";
});

import { eventPayload, findDuplicate } from "./calendar";
import { opsDecision, opsMessage } from "./watchdog";
import { shouldAlert, alertText, rankOf, sameBill } from "./invoices";
import { normalizeCurrency, toUsd } from "@/lib/verify";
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
  it("the same flight number on another date is a different flight, not a duplicate", () => {
    const it2 = { ...base, kind: "travel", title: "Flight LHR-LIN BA570", allDay: false, timezone: "Europe/London", startAt: toInstant("2026-11-04T10:30", "Europe/London") } as Item;
    const lastWeek = [{ id: "x", htmlLink: "l", summary: "BA570 London to Milan", start: { dateTime: "2026-10-28T10:30:00Z" }, end: { dateTime: "2026-10-28T12:35:00Z" } }];
    expect(findDuplicate(it2, lastWeek)).toBeNull();
  });
});

const bill = (o: Record<string, unknown>) =>
  ({ kind: "invoice", usdApprox: 500, currency: "USD", finalNotice: false, dueDate: null, receivedAt: new Date("2026-11-01T09:00:00Z"), amount: 500, ...o }) as Parameters<typeof shouldAlert>[0];
const now = new Date("2026-11-01T10:00:00Z");

describe("instant alerts", () => {
  it("$500k invoice alerts immediately", () => {
    expect(shouldAlert(bill({ usdApprox: 500000, amount: 500000 }), now)).toEqual({ yes: true, why: "large" });
  });
  it("a final notice for a bill already alerted as large alerts again; another reminder doesn't", () => {
    const d = shouldAlert(bill({ usdApprox: 500000, amount: 500000, finalNotice: true }), now);
    expect(d.why).toBe("final");
    expect(rankOf(d.why) > rankOf("large")).toBe(true);
    expect(rankOf("final") > rankOf("final")).toBe(false);
    expect(rankOf("large") > rankOf("baseline")).toBe(false);
  });
  it("a bill in a currency we can't price alerts instead of passing as small", () => {
    expect(toUsd(50000, "BHD")! > 100000).toBe(true);
    expect(shouldAlert(bill({ amount: 50000, currency: "XYZ", usdApprox: null }), now)).toEqual({ yes: true, why: "currency" });
  });
  it("read late after an outage still alerts; the 30-day backfill doesn't", () => {
    const createdAt = new Date("2026-11-01T09:30:00Z");
    expect(shouldAlert(bill({ usdApprox: 500000, receivedAt: new Date("2026-10-29T09:00:00Z"), createdAt }), now).yes).toBe(true);
    expect(shouldAlert(bill({ usdApprox: 500000, receivedAt: new Date("2026-10-10T09:00:00Z"), createdAt }), now).yes).toBe(false);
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

describe("same bill or not", () => {
  const b = (o: Record<string, unknown>) => ({ vendor: "Apex Leasing", amount: 120000, currency: "USD", invoiceNumber: null, issueDate: null, receivedAt: new Date("2026-10-01T00:00:00Z"), ...o }) as Parameters<typeof sameBill>[0];
  it("monthly bills for the same amount are different bills", () => {
    expect(sameBill(b({}), b({ receivedAt: new Date("2026-11-01T00:00:00Z") }))).toBe(false);
    expect(sameBill(b({ invoiceNumber: "A-101" }), b({ invoiceNumber: "A-102", receivedAt: new Date("2026-10-02T00:00:00Z") }))).toBe(false);
  });
  it("the same invoice by number, or same amount and currency within days, is one bill", () => {
    expect(sameBill(b({ invoiceNumber: "INV 55" }), b({ invoiceNumber: "inv-55", amount: 1 }))).toBe(true);
    expect(sameBill(b({}), b({ receivedAt: new Date("2026-10-03T00:00:00Z") }))).toBe(true);
    expect(sameBill(b({}), b({ currency: "EUR" }))).toBe(false);
  });
  it("currency symbols are understood", () => {
    expect(["$", "US$", "A$", "RMB", "€", "£", "HK$", "eur"].map(normalizeCurrency)).toEqual(["USD", "USD", "AUD", "CNY", "EUR", "GBP", "HKD", "EUR"]);
    expect(normalizeCurrency("dollars")).toBeNull();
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


describe("system emails to Autoploy stay calm", () => {
  const t = (h: number) => new Date(Date.UTC(2026, 10, 2, 0, 0) + h * 3600_000);
  const AI = "AI unavailable since 12:05 UTC: Anthropic credit has run out, top it up";
  it("one email when it breaks, nothing hourly, one reminder a day, one when fixed", () => {
    let s = opsDecision(null, [AI], t(0));
    expect(s.send).toBe("new");
    for (const h of [1, 2, 5, 12, 23]) {
      s = opsDecision(s.next, [AI], t(h));
      expect(s.send).toBeNull();
    }
    s = opsDecision(s.next, [AI], t(24));
    expect(s.send).toBe("reminder");
    s = opsDecision(s.next, [], t(24.25));
    expect(s.send).toBeNull();
    s = opsDecision(s.next, [], t(24.75));
    expect(s.send).toBe("fixed");
    expect(s.next).toBeNull();
  });
  it("changing counts and a problem that comes and goes are not news; a new kind of problem is", () => {
    let s = opsDecision(null, ["3 email(s) could not be read in the last 24h"], t(0));
    s = opsDecision(s.next, ["4 email(s) could not be read in the last 24h"], t(1));
    expect(s.send).toBeNull();
    s = opsDecision(s.next, ["4 email(s) could not be read in the last 24h", "Xero: invalid_grant"], t(2));
    expect(s.send).toBe("new");
    s = opsDecision(s.next, ["4 email(s) could not be read in the last 24h"], t(3));
    expect(s.send).toBeNull();
    s = opsDecision(s.next, ["4 email(s) could not be read in the last 24h", "Xero: invalid_grant"], t(4));
    expect(s.send).toBeNull();
  });
  it("messages are plain and say what happens next", () => {
    const m = opsMessage("new", [AI], null);
    expect(m.subject).toBe(`[EBM OS] Problem: ${AI}`);
    expect(m.text).toContain("Nothing is lost");
    expect(m.text).toContain("one reminder a day");
  });
});

import { routeFor, isOwnInvoice } from "./hubdoc";
describe("which company's Hubdoc a bill goes to", () => {
  it("reads the bill-to name", () => {
    expect(routeFor("Earl Bamber Motorsport Pte Ltd")?.entity).toBe("EBM Asia");
    expect(routeFor("EBM ASIA")?.entity).toBe("EBM Asia");
    expect(routeFor("Earl Bamber Motorsport Australia Pty Ltd")?.entity).toBe("EBM Australia");
    expect(routeFor("EBM Pty Ltd")?.entity).toBe("EBM Australia");
    expect(routeFor("Pioneer Sport LLC, 123 Main St")?.entity).toBe("Pioneer Sport LLC");
    expect(routeFor("PIONEER PTE. LTD.")?.entity).toBe("Pioneer Pte Ltd");
    expect(routeFor("Earl Bamber")).toBeNull(); // a person, not a company: wait for Earl to say
    expect(routeFor(null)).toBeNull();
  });
  it("EBM's own outgoing invoices are sales, not bills", () => {
    expect(isOwnInvoice("Earl Bamber Motorsport")).toBe(true);
    expect(isOwnInvoice("Pioneer Sport LLC")).toBe(true);
    expect(isOwnInvoice("Porsche Motorsport Asia Pacific")).toBe(false);
  });
  it("Australia has no address yet, so its bills wait", () => {
    expect(routeFor("EBM Australia Pty Ltd")?.address).toBeNull();
    expect(routeFor("EBM Asia")?.address).toContain("@app.hubdoc.com");
  });
});

describe("missing from Xero is only said about bills whose Xero we can see", () => {
  it("EBM Asia / Australia bills yes; Pioneer, personal and EBM's own sales no", async () => {
    const { xeroCheckable } = await import("./invoices");
    const names = new Set(["EBM Asia", "EBM Australia"]);
    const b = (vendor: string, billTo: string | null) => ({ source: "email", vendor, billTo });
    expect(xeroCheckable(b("DHL Global Forwarding", "Earl Bamber Motorsport Pte Ltd"), names)).toBe(true);
    expect(xeroCheckable(b("TorFX", "EBM Australia Pty Ltd"), names)).toBe(true);
    expect(xeroCheckable(b("Google LLC", "Pioneer Sport LLC"), names)).toBe(false);
    expect(xeroCheckable(b("Courtyard by Marriott", "Earl Bamber"), names)).toBe(false);
    expect(xeroCheckable(b("Earl Bamber Motorsport", "Some Customer Ltd"), names)).toBe(false);
    expect(xeroCheckable(b("EBM Australia Pty Ltd", "Earl Bamber Motorsport Pte"), names)).toBe(true); // intercompany
  });
});
