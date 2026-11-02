import { describe, it, expect, beforeAll } from "vitest";

beforeAll(() => {
  process.env.EBM_TIMEZONE = "Asia/Singapore";
  process.env.VAULT_KEY = "x";
});

import { isScannedMailbox, timesInText, dayMonthsInText, checkEvidence, amountsInText, amountInText, toUsd, familyKey, similarity, flightNumbers, ymdInZone, quoteFound } from "./verify";
import { verifyItem, verifyInvoice, toInstant, fingerprint, invoiceFingerprint, cleanLocal, validLocal, type Item, type Invoice } from "./extract";
import { looksGarbled } from "./transcribe";
import { kindOf } from "./docs";

// ---------------- the leak: only the allowlisted mailbox is ever read ----------------
describe("mailbox allowlist (fail closed)", () => {
  it("reads only listed mailboxes", () => {
    expect(isScannedMailbox("earlbambermotorsport@gmail.com", "earlbambermotorsport@gmail.com")).toBe(true);
    expect(isScannedMailbox("EarlBamberMotorsport@gmail.com", " earlbambermotorsport@gmail.com ")).toBe(true);
    expect(isScannedMailbox("someone@else.com", "earlbambermotorsport@gmail.com")).toBe(false);
  });
  it("reads nothing when no allowlist is set", () => {
    expect(isScannedMailbox("earlbambermotorsport@gmail.com", "")).toBe(false);
  });
  it("never reads an Autoploy mailbox, even if listed by mistake", () => {
    expect(isScannedMailbox("jaiden@autoploy.us", "jaiden@autoploy.us,earlbambermotorsport@gmail.com")).toBe(false);
  });
});

// ---------------- times and dates ----------------
describe("times in text", () => {
  it("reads 24h, 12h and timetable rows", () => {
    expect(timesInText("10:30 | 12:00 | FIA WEC FP1 | Track")).toEqual(["10:30", "12:00"]);
    expect(timesInText("BA222 British Airways BNA -> LHR 18:40 - 08:50 Earl Bamber").sort()).toEqual(["08:50", "18:40"]);
    expect(timesInText("call at 3pm HK time")).toEqual(["15:00"]);
    expect(timesInText("9.30am start")).toEqual(["09:30"]);
    expect(timesInText("Start Time : 15:15 - Heat Duration : 1 Hour")).toEqual(["15:15"]);
  });
  it("does not read dates as times", () => {
    expect(timesInText("Double (5 nights) 4 – 9 Nov Earl Bamber")).toEqual([]);
    expect(timesInText("due 06.11.2026")).toEqual([]);
  });
});

describe("dates in text", () => {
  it("reads day headings, ranges and numeric dates", () => {
    expect(dayMonthsInText("Friday 6 November")).toContainEqual({ d: 6, m: 11 });
    expect(dayMonthsInText("Double (5 nights) 4 – 9 Nov Earl Bamber")).toEqual(expect.arrayContaining([{ d: 4, m: 11 }, { d: 9, m: 11 }]));
    expect(dayMonthsInText("Wed, 4 Nov 2026 17:25")).toContainEqual({ d: 4, m: 11 });
    expect(dayMonthsInText("Entries close December 3rd")).toContainEqual({ d: 3, m: 12 });
    expect(dayMonthsInText("6 de noviembre")).toContainEqual({ d: 6, m: 11 });
    expect(dayMonthsInText("06/11/2026")).toEqual(expect.arrayContaining([{ d: 6, m: 11 }, { d: 11, m: 6 }]));
  });
});

describe("evidence check: never invent or misplace a date or time", () => {
  const base = { end: null, allDay: false, dateQuote: "Friday 6 November", dateQuoteFound: true };
  it("accepts a timetable row on the right day", () => {
    expect(checkEvidence({ ...base, start: "2026-11-06T10:30", quote: "10:30 | 12:00 | FIA WEC FP1 | Track" }).ok).toBe(true);
  });
  it("rejects the right row on the wrong day", () => {
    expect(checkEvidence({ ...base, start: "2026-11-07T10:30", quote: "10:30 | 12:00 | FIA WEC FP1 | Track" }).ok).toBe(false);
  });
  it("rejects a time that isn't in the quote", () => {
    expect(checkEvidence({ ...base, start: "2026-11-06T11:30", quote: "10:30 | 12:00 | FIA WEC FP1 | Track" }).ok).toBe(false);
  });
  it("turns an invented hotel check-in time into an all-day stay", () => {
    const r = checkEvidence({ start: "2026-11-04T15:00", end: "2026-11-09T11:00", allDay: false, quote: "Double (5 nights) 4 – 9 Nov Earl Bamber", dateQuote: null, dateQuoteFound: false });
    expect(r.ok).toBe(true);
    expect(r.forceAllDay).toBe(true);
  });
  it("flags (check) when the day can't be verified", () => {
    expect(checkEvidence({ start: "2026-11-06T10:30", end: null, allDay: false, quote: "10:30 | 12:00 | FP1", dateQuote: null, dateQuoteFound: false }).capConfidence).toBe(79);
  });
});

const src = (name: string, text: string) => ({ name, text });
const item = (o: Partial<Item>): Item => ({
  title: "FIA WEC FP1 - Monza", kind: "session", start: "2026-11-06T10:30", end: "2026-11-06T12:00", allDay: false, timezone: "Europe/Rome", endTimezone: null,
  location: null, sourceName: "Timetable.pdf", sourceQuote: "10:30 | 12:00 | FIA WEC FP1 | Track", dateQuote: "Friday 6 November", confidence: 95, ...o,
});
const sent = new Date("2026-10-31T10:00:00Z");
const now = new Date("2026-11-01T10:00:00Z");
const timetable = src("Timetable.pdf", "--- page 1 ---\nFriday 6 November\n10:30 | 12:00 | FIA WEC FP1 | Track\n14:30 | 16:00 | FIA WEC FP2 | Track");

describe("verifyItem end to end (no AI)", () => {
  it("keeps a correct item", () => {
    const r = verifyItem(item({}), [src("email body", "see attached"), timetable], sent, now);
    expect(r.item?.start).toBe("2026-11-06T10:30");
    expect(r.item?.family).toBe("timetable");
  });
  it("drops an item whose quote isn't in any document", () => {
    expect(verifyItem(item({ sourceQuote: "10:30 | 12:00 | FIA WEC FP3 | Track" }), [timetable], sent, now).dropped).toMatch(/quote/);
  });
  it("finds the quote even if the AI named the wrong attachment", () => {
    expect(verifyItem(item({ sourceName: "Other.pdf" }), [src("Other.pdf", "nothing"), timetable], sent, now).item?.sourceName).toBe("Timetable.pdf");
  });
  it("drops past events and implausible years", () => {
    expect(verifyItem(item({ start: "2026-10-20T10:30", end: null, dateQuote: null }), [src("Timetable.pdf", "10:30 | 12:00 | FIA WEC FP1 | Track")], sent, now).dropped).toBeTruthy();
    expect(verifyItem(item({ start: "2028-11-06T10:30" }), [timetable], sent, now).dropped).toMatch(/implausible/);
  });
  it("caps confidence for documents read visually", () => {
    const r = verifyItem(item({}), [{ ...timetable, transcribed: true }], sent, now);
    expect(r.item!.confidence).toBeLessThanOrEqual(85);
  });
});

describe("all-day dates stay on the right day in Asian timezones", () => {
  it("3 Dec in Kuala Lumpur is 3 Dec, not 2 Dec", () => {
    const at = toInstant("2026-12-03", "Asia/Kuala_Lumpur");
    expect(at.toISOString().slice(0, 10)).toBe("2026-12-02"); // the old bug: UTC date
    expect(ymdInZone(at, "Asia/Kuala_Lumpur")).toBe("2026-12-03"); // what we now use
  });
  it("converts local times correctly incl. summer time", () => {
    expect(toInstant("2026-11-06T10:30", "Europe/Rome").toISOString()).toBe("2026-11-06T09:30:00.000Z");
    expect(toInstant("2026-07-14T09:00", "Europe/Madrid").toISOString()).toBe("2026-07-14T07:00:00.000Z");
    expect(toInstant("2026-12-20T10:00", "Asia/Tokyo").toISOString()).toBe("2026-12-20T01:00:00.000Z");
  });
  it("validates local strings strictly", () => {
    expect(validLocal("2026-02-30")).toBe(false);
    expect(validLocal("2026-11-05T09:00")).toBe(true);
    expect(cleanLocal("2026-11-05T09:00:00+01:00")).toBe("2026-11-05T09:00");
  });
});

// ---------------- money ----------------
describe("amounts", () => {
  it("reads every common format", () => {
    expect(amountsInText("Total due: USD 500,000.00")).toContain(500000);
    expect(amountsInText("Importe total: 1.234,56 €")).toContain(1234.56);
    expect(amountsInText("AUD 9 648")).toContain(9648);
    expect(amountsInText("Total MYR 12,500")).toContain(12500);
    expect(amountsInText("approx $0.5m")).toContain(500000);
  });
  it("verifies the amount word for word", () => {
    expect(amountInText(500000, "TOTAL AMOUNT DUE USD 500,000.00")).toBe(true);
    expect(amountInText(50000, "TOTAL AMOUNT DUE USD 500,000.00")).toBe(false);
  });
  it("sizes bills in USD for alerts", () => {
    expect(toUsd(500000, "USD")).toBe(500000);
    expect(toUsd(10000, "AUD")!).toBeGreaterThan(5000);
    expect(toUsd(100, "XYZ")).toBeNull();
  });
});

const inv = (o: Partial<Invoice>): Invoice => ({
  vendor: "Apex Logistics Ltd", amount: 500000, currency: "USD", amountQuote: "TOTAL AMOUNT DUE: USD 500,000.00", invoiceNumber: "INV-2026-0042",
  issueDate: "2026-11-01", dueDate: "2026-11-03", billTo: "Earl Bamber Motorsport Asia", kind: "invoice", finalNotice: false, sourceName: "INV-2026-0042.pdf", confidence: 95, ...o,
});
const invoicePdf = src("INV-2026-0042.pdf", "TAX INVOICE\nApex Logistics Ltd\nBill to: Earl Bamber Motorsport Asia\nInvoice no: INV-2026-0042\nTOTAL AMOUNT DUE: USD 500,000.00\nDue: 3 November 2026");

describe("verifyInvoice: a bill is never dropped", () => {
  it("verifies a correct $500k invoice", () => {
    const r = verifyInvoice(inv({}), [src("email body", "please find attached"), invoicePdf]);
    expect(r.verified).toBe(true);
    expect(r.amount).toBe(500000);
  });
  it("keeps but flags an amount that isn't in the document", () => {
    const r = verifyInvoice(inv({ amount: 50000 }), [invoicePdf]);
    expect(r.verified).toBe(false);
    expect(r.confidence).toBeLessThanOrEqual(50);
  });
  it("keeps a bill with no readable amount", () => {
    expect(verifyInvoice(inv({ amount: null, amountQuote: null }), [invoicePdf]).verified).toBe(false);
  });
  it("same invoice twice = one fingerprint", () => {
    expect(invoiceFingerprint(inv({}))).toBe(invoiceFingerprint(inv({ vendor: "APEX LOGISTICS LTD." })));
    expect(invoiceFingerprint(inv({}))).not.toBe(invoiceFingerprint(inv({ amount: 400000 })));
  });
});

// ---------------- documents ----------------
describe("documents", () => {
  it("spots broken-font PDFs", () => {
    expect(looksGarbled('!"#$"%"&\'"()"*++,-.""$/ &\' 0$ 1" 1""22) &\' 1 3 4,,0,5$"!62,42.')).toBe(true);
    expect(looksGarbled("--- page 1 ---\nFriday 6 Nov\nFP1 09:00 - 10:30\nQualifying 15:00 - 15:20")).toBe(false);
  });
  it("recognises PDFs even when labelled as unknown files", () => {
    expect(kindOf("Invoice 123.pdf", "application/octet-stream")).toBe("pdf");
    expect(kindOf("Schedule.xlsx", "application/octet-stream")).toBe("xlsx");
    expect(kindOf("fwd.eml", "message/rfc822")).toBe("eml");
    expect(kindOf("invite.ics", "application/ics")).toBe("text");
  });
  it("groups document versions", () => {
    expect(familyKey("Monza Drivers Timetable - V1.pdf")).toBe(familyKey("Monza Drivers Timetable - V2.pdf"));
    expect(familyKey("Monza Drivers Timetable - V1.pdf")).not.toBe(familyKey("Drivers Monza Travel - V1.pdf"));
    expect(familyKey("email body")).toBeNull();
  });
});

describe("duplicates against his own calendar", () => {
  it("matches flights by number and events by title", () => {
    expect(flightNumbers("Flight LHR-LIN BA570")).toContain("BA570");
    expect(flightNumbers("BA 570 London to Milan")).toContain("BA570");
    expect(similarity("Hypercar Quali - Monza", "Monza Hypercar Quali")).toBeGreaterThanOrEqual(0.6);
    expect(similarity("FP1 - Monza", "Dentist")).toBe(0);
  });
  it("fingerprints are stable across punctuation", () => {
    expect(fingerprint({ title: "FP1 - Barcelona", kind: "session", start: "2026-11-14T09:00" })).toBe(fingerprint({ title: "FP1 – Barcelona!", kind: "session", start: "2026-11-14T09:00" }));
  });
  it("quote matching ignores spacing, case and dash style", () => {
    expect(quoteFound("Friday 14 Nov\n  FP1   09:00 – 10:30", "fp1 09:00 - 10:30")).toBe(true);
    expect(quoteFound("FP1 09:00 - 10:30", "FP2 09:00 - 10:30")).toBe(false);
  });
});

describe("broken-font detector on real samples", () => {
  it("catches the real Monza timetable garbage, passes real tables and invoices", () => {
    const monza = `!"#$"%"&'"()"*++,-.""$/ &' 0$ 1" 1""22) &' 1 3 4,,0,5$"!62,42. 7 1"2623 8 9).26   : (2""*""/ (2 1";".':: :8: 52"<"0.',=.">). ()2 1";".'? ? 4+".$"!."+.' @.2+ 1";".'? A
DEFGE HIJ DHDDKLI MNFOH MFGEKOKMFIED`;
    expect(looksGarbled(monza)).toBe(true);
    expect(looksGarbled("10:30 | 12:00 | FIA WEC FP1 | Track | WEC on Track\n14:30 | 16:00 | FIA WEC FP2 | Track")).toBe(false);
    expect(looksGarbled("TAX INVOICE\nTotal due: USD 500,000.00 (incl. GST 0%)\nBank: HSBC / IBAN GB29 NWBK 6016 1331 9268 19")).toBe(false);
    expect(looksGarbled("Fattura n. 42 – Importo: € 1.234,56 – Scadenza: 30/11/2026")).toBe(false);
  });
});

import { weekdaysInText } from "./verify";
describe("daylight saving and weekday headings", () => {
  it("all-day and timed items on a clock-change day land on the right day and hour", () => {
    expect(toInstant("2026-10-04", "Australia/Sydney").toISOString()).toBe("2026-10-03T14:00:00.000Z"); // midnight before the change
    expect(ymdInZone(toInstant("2026-10-04", "Australia/Sydney"), "Australia/Sydney")).toBe("2026-10-04");
    expect(toInstant("2026-10-04T09:00", "Australia/Sydney").toISOString()).toBe("2026-10-03T22:00:00.000Z"); // after: UTC+11
    expect(toInstant("2026-10-03T23:00", "Australia/Sydney").toISOString()).toBe("2026-10-03T13:00:00.000Z"); // before: UTC+10
    expect(toInstant("2026-03-08T03:30", "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(toInstant("2026-09-27", "Pacific/Auckland").toISOString()).toBe("2026-09-26T12:00:00.000Z");
  });
  it("a weekday heading must match the date, and is marked (check)", () => {
    expect(weekdaysInText("SATURDAY")).toEqual([6]);
    expect(weekdaysInText("Sabato 5")).toEqual([6]);
    const ok = checkEvidence({ start: "2026-12-05T10:00", end: null, allDay: false, quote: "Warm up 10:00", dateQuote: "SATURDAY", dateQuoteFound: true });
    expect(ok).toMatchObject({ ok: true, capConfidence: 79 });
    expect(checkEvidence({ start: "2026-12-04T10:00", end: null, allDay: false, quote: "Warm up 10:00", dateQuote: "SATURDAY", dateQuoteFound: true }).ok).toBe(false);
  });
  it("a time zone the AI made up keeps the day, shows the written time, and is marked (check)", () => {
    const r = verifyItem(
      { title: "FP1 - Monza", kind: "session", start: "2026-12-04T09:00", end: null, allDay: false, timezone: "Europe/Monza", endTimezone: null, location: null, sourceName: "email body", sourceQuote: "FP1 09:00", dateQuote: "Friday 4 December", confidence: 95 },
      [{ name: "email body", text: "Friday 4 December\nFP1 09:00" }],
      new Date("2026-11-01T00:00:00Z"),
      new Date("2026-11-01T00:00:00Z"),
    );
    expect(r.item).toMatchObject({ title: "FP1 - Monza (09:00 local time)", start: "2026-12-04", allDay: true });
    expect(r.item!.confidence).toBeLessThanOrEqual(79);
  });
});

import { sniffImage, readAttachment } from "./docs";
import { flatten } from "@/connectors/google";
describe("attachments and bodies that used to be missed", () => {
  it("knows the real image type from the bytes", () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe("image/png");
  });
  it("reads HTML, XML and signed Italian e-invoices; says so for formats it can't read", async () => {
    expect(kindOf("fattura.xml.p7m", "application/octet-stream")).toBe("p7m");
    expect(kindOf("IMG_0042.HEIC", "image/heic")).toBe("image-unsupported");
    const xml = '<?xml version="1.0"?><p:FatturaElettronica><ImportoTotaleDocumento>12500.00</ImportoTotaleDocumento></p:FatturaElettronica>';
    const p7m = Buffer.concat([Buffer.from([0x30, 0x82, 0x01]), Buffer.from("junk"), Buffer.from(xml), Buffer.from([0x00, 0xa0])]);
    expect((await readAttachment(p7m, "IT01234_abc.xml.p7m", "application/pkcs7-mime")).docs[0].text).toContain("12500.00");
    expect((await readAttachment(Buffer.from("<p>Due 3 Dec</p>"), "invoice.html", "text/html")).docs[0].text).toBe("Due 3 Dec");
    expect((await readAttachment(Buffer.alloc(70_000), "scan.tiff", "image/tiff")).notes[0]).toContain("can't read");
    expect((await readAttachment(Buffer.from("PK"), "docs.zip", "application/zip")).notes[0]).toContain("zipped");
  });
  it("uses the HTML body when the plain-text part is only a stub", () => {
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    const m = { payload: { mimeType: "multipart/alternative", parts: [
      { mimeType: "text/plain", body: { data: b64("View this email in your browser") } },
      { mimeType: "text/html", body: { data: b64("<p>Invoice INV-9 for EUR 48,200.00 is due on 15 November 2026. Please pay to the account below. Thank you for your business.</p>") } },
    ] } } as unknown as Parameters<typeof flatten>[0];
    expect(flatten(m).text).toContain("EUR 48,200.00");
  });
});

describe("flights use the airports' own clocks", () => {
  it("a Nashville departure is on Nashville time even if the AI says Sydney", () => {
    const r = verifyItem(
      { title: "Flight BA222 BNA-LHR", kind: "travel", start: "2026-11-02T18:40", end: "2026-11-03T08:50", allDay: false, timezone: "Australia/Sydney", endTimezone: null, location: null, sourceName: "email body", sourceQuote: "BA222 British Airways BNA -> LHR 18:40 - 08:50", dateQuote: "2 November", confidence: 90 },
      [{ name: "email body", text: "Monday 2 November\nBA222 British Airways BNA -> LHR 18:40 - 08:50" }],
      new Date("2026-10-20T00:00:00Z"),
      new Date("2026-10-20T00:00:00Z"),
    );
    expect(r.item).toMatchObject({ timezone: "America/Chicago", endTimezone: "Europe/London" });
    expect(toInstant(r.item!.start, r.item!.timezone).toISOString()).toBe("2026-11-03T00:40:00.000Z");
  });
});
