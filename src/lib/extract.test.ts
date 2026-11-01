import { describe, it, expect } from "vitest";
import { quoteFound, fingerprint, toInstant, cleanLocal, validLocal } from "./extract";
import { looksSchedulable } from "@/jobs/scan-inbox";
import { htmlToText } from "@/connectors/google";

describe("quoteFound", () => {
  it("matches across whitespace and case", () => {
    const src = "Friday 14 Nov\n  FP1   09:00 - 10:30\nQualifying 15:00";
    expect(quoteFound(src, "fp1 09:00 - 10:30")).toBe(true);
    expect(quoteFound(src, "FP1 09:00-10:30")).toBe(false); // different text, must not pass
    expect(quoteFound(src, "Race 12:00")).toBe(false);
  });
});

describe("fingerprint", () => {
  it("same event from two emails collapses", () => {
    const a = fingerprint({ title: "FP1 - Barcelona", kind: "session", start: "2026-11-14T09:00" });
    const b = fingerprint({ title: "FP1 – Barcelona!", kind: "session", start: "2026-11-14T09:00:00" });
    expect(a).toBe(b);
    expect(fingerprint({ title: "FP2 - Barcelona", kind: "session", start: "2026-11-14T09:00" })).not.toBe(a);
  });
});

describe("toInstant", () => {
  it("converts Barcelona local time to UTC", () => {
    expect(toInstant("2026-11-14T09:00", "Europe/Madrid").toISOString()).toBe("2026-11-14T08:00:00.000Z");
    expect(toInstant("2026-07-14T09:00", "Europe/Madrid").toISOString()).toBe("2026-07-14T07:00:00.000Z"); // summer time
    expect(toInstant("2026-12-20T10:00", "Asia/Tokyo").toISOString()).toBe("2026-12-20T01:00:00.000Z");
    expect(toInstant("2026-12-20", "Australia/Sydney").toISOString()).toBe("2026-12-19T13:00:00.000Z");
  });
});

describe("looksSchedulable", () => {
  it("keeps timetables and PDFs, drops chatter", () => {
    expect(looksSchedulable("Driver Travel & Schedule - BCN", "", [{ name: "itinerary.pdf", mime: "application/pdf" }])).toBe(true);
    expect(looksSchedulable("Re: thanks", "Cheers mate, see you soon", [])).toBe(false);
    expect(looksSchedulable("Entry", "Entry deadline is 3 Dec", [])).toBe(true);
  });
});

describe("htmlToText", () => {
  it("keeps line breaks from block tags", () => {
    expect(htmlToText("<p>FP1 09:00</p><p>FP2 14:00</p>")).toBe("FP1 09:00\nFP2 14:00");
  });
});

describe("cleanLocal / validLocal", () => {
  it("strips offsets and seconds", () => {
    expect(cleanLocal("2026-11-05T09:00:00+01:00")).toBe("2026-11-05T09:00");
    expect(cleanLocal("2026-11-05T09:00Z")).toBe("2026-11-05T09:00");
    expect(cleanLocal("2026-11-05")).toBe("2026-11-05");
    expect(validLocal("2026-11-05T09:00")).toBe(true);
    expect(validLocal("5 Nov 09:00")).toBe(false);
    expect(validLocal("2026-13-40")).toBe(false);
  });
});

import { cleanTitle } from "@/jobs/brief";
describe("cleanTitle", () => {
  it("strips emojis and links", () => {
    expect(cleanTitle("💰 PANW RSU Vest — 40 Shares")).toBe("PANW RSU Vest — 40 Shares");
    expect(cleanTitle("📊 CIO Daily Portfolio Briefing — IBKR | https://www.interactivebrokers.com")).toBe("CIO Daily Portfolio Briefing — IBKR");
    expect(cleanTitle("Frederik: ✈ MEX→CLT • AA 1944")).toBe("Frederik: MEX→CLT • AA 1944");
  });
});
