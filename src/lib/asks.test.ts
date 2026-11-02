import { describe, it, expect } from "vitest";
import { ownWords, staffIn, checkAsks, noNote, plainWhat, DEFAULT_STAFF, type RawAsk } from "./asks";

const FOOTER = `This email and any files transmitted with it are confidential and are
intended solely for the use of the addressee. If you are not the intended
recipient, then you are requested to notify us by return email.`;

describe("Earl's own words are separated from the quoted email", () => {
  it("a Gmail reply: his note only, the footer dropped, the quoted email kept as context", () => {
    const body = `Hi Bruce,

Can you please give an update about how we get ahead of sim software and
value etc with the subcription etc?

Thanks

Earl

${FOOTER}


On Sun, Nov 1, 2026 at 5:11 PM <bruce@earlbambermotorsport.com> wrote:

> Morning Earl,
>
> An update on last week's WIP as follows:
>    - GWO – Dyno dampers`;
    const w = ownWords(body);
    expect(w.own).toContain("Can you please give an update");
    expect(w.own).not.toContain("confidential");
    expect(w.own).not.toContain("WIP");
    expect(w.earlier).toContain("An update on last week's WIP");
    expect(w.earlier).not.toMatch(/^>/m);
    expect(w.forwarded).toBe(false);
  });

  it("a forward with no note: nothing of his own, the forwarded email is there", () => {
    const body = `${FOOTER}


---------- Forwarded message ---------
From: <ryanooi@eksmotorsports.com>
Date: Tue, Oct 27, 2026 at 9:45 AM
Subject: PCCA Container Arrival in Sepang

Please arrange for the collection of your PCCA cars and equipment within
the allocated time slot.`;
    const w = ownWords(body);
    expect(w.own).toBe("");
    expect(w.forwarded).toBe(true);
    expect(noNote(w.own)).toBe(true);
    expect(w.earlier).toContain("Please arrange for the collection");
  });

  it("an Outlook forward from his phone", () => {
    const body = `Get Outlook for iOS<https://aka.ms/o0ukef>
________________________________
From: Jochen <jochen@affalterbach.racing>
Sent: Tuesday, 20 October 2026 09:59:56
Subject: CSP-Backorder

Do want to pick the damper soon….(?)`;
    const w = ownWords(body);
    expect(w.own).toBe("");
    expect(w.forwarded).toBe(true);
    expect(w.earlier).toContain("pick the damper");
  });

  it("his signature block is not his words", () => {
    const w = ownWords(`Hi Ben,\n\nPlease send the transfer details to Sharyn.\n\nThanks\n\nEarl\n\n\n   <https://www.earlbambermotorsport.com/>\n\n[image: Earl Bamber]\n[image: Director]`);
    expect(w.own).toBe("Hi Ben,\n\nPlease send the transfer details to Sharyn.\n\nThanks\n\nEarl");
  });

  it("'Thanks, Earl' alone counts as no note", () => {
    expect(noNote("Thanks\n\nEarl")).toBe(true);
    expect(noNote("Hi guys, FYI")).toBe(true);
    expect(noNote("Andrew can you handle this")).toBe(false);
  });
});

describe("requests read well for Earl", () => {
  it("never talks about Earl in the third person", () => {
    expect(plainWhat("Tell Earl when the 100K AUD is sent to EBM Asia")).toBe("Confirm when the 100K AUD is sent to EBM Asia");
    expect(plainWhat("Let Earl know  when the GT3R funds arrive")).toBe("Confirm when the GT3R funds arrive");
    expect(plainWhat("Send Earl's proposals to Ben")).toBe("Send your proposals to Ben");
  });
});

describe("who is staff", () => {
  it("listed staff and anyone at the team's domain; not outsiders, not Earl", () => {
    const s = staffIn(
      `"ben@earlbambermotorsport.com" <ben@earlbambermotorsport.com>, Jamie Taylor <jtaylor@porsche.co.nz>, Match <matchcwc@gmail.com>, newguy@earlbambermotorsport.com, Earl <earlbambermotorsport@gmail.com>`,
      DEFAULT_STAFF,
      ["earlbambermotorsport@gmail.com"],
    );
    expect(s.map((x) => x.name)).toEqual(["Ben", "Match", "Newguy"]);
  });
  it("nobody from the team: nothing to track", () => {
    expect(staffIn("GTA <e-ando@mail-supergt.net>", DEFAULT_STAFF)).toEqual([]);
  });
});

describe("only trustworthy requests are kept", () => {
  const own = "Hi Andrew,\n\nCould you please check with DSV on the shipping timeline by Friday? Also send me the tyre list.\n\nThanks\nEarl";
  const staff = DEFAULT_STAFF.filter((s) => ["Andrew", "Ben"].includes(s.name));
  const sentAt = new Date("2026-10-28T02:00:00Z"); // Wed 28 Oct in Singapore
  const ctx = { own, earlier: "", staff, sentAt, openIds: ["ask-1"] };
  const raw = (x: Partial<RawAsk>): RawAsk => ({ people: ["andrew@earlbambermotorsport.com"], what: "Check the shipping timeline with DSV", quote: "check with DSV on the shipping timeline", due: null, dueQuote: null, sameAs: null, ...x });

  it("keeps a request in his words, with the deadline when the deadline's words are there", () => {
    const r = checkAsks([raw({ due: "2026-10-30", dueQuote: "by Friday" })], ctx);
    expect(r.asks).toEqual([{ people: ["andrew@earlbambermotorsport.com"], what: "Check the shipping timeline with DSV", quote: "check with DSV on the shipping timeline", due: "2026-10-30", sameAs: null, fromForward: false }]);
  });
  it("drops a request whose words aren't in his email", () => {
    const r = checkAsks([raw({ quote: "please book the flights to Adelaide" })], ctx);
    expect(r.asks).toEqual([]);
    expect(r.dropped[0].reason).toMatch(/quote not found/);
  });
  it("drops people who aren't staff on this email", () => {
    expect(checkAsks([raw({ people: ["jtaylor@porsche.co.nz"] })], ctx).asks).toEqual([]);
    expect(checkAsks([raw({ people: ["Andrew Blakey <andrew@earlbambermotorsport.com>", "someone@else.com"] })], ctx).asks[0].people).toEqual(["andrew@earlbambermotorsport.com"]);
  });
  it("a deadline with no words behind it, or a silly date, is left out", () => {
    expect(checkAsks([raw({ due: "2026-10-30", dueQuote: "end of the week" })], ctx).asks[0].due).toBeNull();
    expect(checkAsks([raw({ due: "2025-01-01", dueQuote: "by Friday" })], ctx).asks[0].due).toBeNull();
    expect(checkAsks([raw({ due: "Friday", dueQuote: "by Friday" })], ctx).asks[0].due).toBeNull();
  });
  it("links to an open request only when that request exists", () => {
    expect(checkAsks([raw({ sameAs: "ask-1" })], ctx).asks[0].sameAs).toBe("ask-1");
    expect(checkAsks([raw({ sameAs: "made-up" })], ctx).asks[0].sameAs).toBeNull();
  });
  it("the same request twice in one email is kept once", () => {
    expect(checkAsks([raw({}), raw({ what: "check the shipping timeline with DSV " })], ctx).asks).toHaveLength(1);
  });
  it("words from the forwarded email count only when he wrote nothing himself", () => {
    const fwd = { ...ctx, own: "", earlier: "Please arrange for the collection of your PCCA cars." };
    expect(checkAsks([raw({ what: "Arrange the PCCA car collection", quote: "arrange for the collection of your PCCA cars" })], fwd).asks[0].fromForward).toBe(true);
    const withNote = { ...ctx, earlier: "Please arrange for the collection of your PCCA cars." };
    expect(checkAsks([raw({ what: "Arrange the PCCA car collection", quote: "arrange for the collection of your PCCA cars" })], withNote).asks).toEqual([]);
  });
});
