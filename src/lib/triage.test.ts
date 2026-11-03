import { describe, it, expect } from "vitest";
import { isAutomated, checkTriage, type RawTriage } from "./triage";

describe("automated mail never needs Earl and costs nothing", () => {
  it("catches the usual senders", () => {
    for (const f of ["Uber <noreply@uber.com>", "LinkedIn <notifications-noreply@linkedin.com>", "CIMB Marketing <noreply@marketing.cimb.com.my>", '"Amazon.com" <shipment-tracking@amazon.com>', "Fundstrat Direct <research@fsinsight.com>", "Google <no-reply@accounts.google.com>"]) expect(isAutomated(f, "hello")).toBe(true);
  });
  it("leaves people alone", () => {
    for (const f of ["Fabia Breuer <fabia.breuer@lang-rahmann.de>", "Jamie Taylor <jtaylor@porsche.co.nz>", "<bruce@earlbambermotorsport.com>", "accounts@earlbambermotorsport.com"]) expect(isAutomated(f, "Re: contract")).toBe(false);
  });
});

describe("the triage is checked before it is shown", () => {
  const ctx = { text: "Please sign and return the 2027 entry by Friday 6 November.", receivedAt: new Date("2026-11-03T02:00:00Z") };
  const raw = (x: Partial<RawTriage>): RawTriage => ({ priority: "P1", needsYou: true, why: "Porsche wants the 2027 entry signed by Friday", actions: [], dueDate: null, dueQuote: null, ...x });
  it("hands over only to real team members", () => {
    const t = checkTriage(raw({ actions: [{ label: "Ask Andrew", kind: "delegate", who: "andrew" }, { label: "Ask Bob", kind: "delegate", who: "Bob" }, { label: "Reply", kind: "reply", who: "Andrew" }] }), ctx);
    expect(t.actions).toEqual([{ label: "Ask Andrew", kind: "delegate", who: "Andrew" }, { label: "Reply", kind: "reply", who: null }]);
  });
  it("a deadline needs its words in the email", () => {
    expect(checkTriage(raw({ dueDate: "2026-11-06", dueQuote: "by Friday 6 November" }), ctx).dueDate).toBe("2026-11-06");
    expect(checkTriage(raw({ dueDate: "2026-11-06", dueQuote: "next week" }), ctx).dueDate).toBeNull();
    expect(checkTriage(raw({ dueDate: "2027-11-06", dueQuote: "by Friday 6 November" }), ctx).dueDate).toBeNull();
  });
  it("P3 never needs him and gets one action at most", () => {
    const t = checkTriage(raw({ priority: "P3", needsYou: true, actions: [{ label: "Read", kind: "read", who: null }, { label: "Reply", kind: "reply", who: null }] }), ctx);
    expect([t.needsYou, t.actions.length]).toEqual([false, 1]);
  });
});
