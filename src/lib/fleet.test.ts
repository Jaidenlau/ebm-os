import { describe, it, expect } from "vitest";
import { parseExpiry, parseCars, partState, carState, partName } from "./fleet";

describe("expiry dates as the team writes them", () => {
  it.each([
    ["2027-04-01", "2027-04-01"],
    ["2034.0", "2034-12-31"],
    ["2034", "2034-12-31"],
    ["APRIL 2031", "2031-04-30"],
    ["July 2026", "2026-07-31"],
    ["1.2029", "2029-01-31"],
    ["10/27", "2027-10-31"],
    ["25/10/2025", "2025-10-25"],
    ["02/2028", "2028-02-29"],
  ])("%s -> %s", (raw, want) => expect(parseExpiry(raw).date).toBe(want));
  it("x, ?, blank are unknown; N/A is not applicable", () => {
    expect(parseExpiry("x")).toEqual({ date: null, precision: null, na: false });
    expect(parseExpiry("?").date).toBeNull();
    expect(parseExpiry("N/A").na).toBe(true);
  });
});

describe("reading a car tab", () => {
  const sheet = {
    name: "992Cup N833",
    rows: [
      ["EBM Vehicle Data Sheet"],
      ["", "", "", "", "", "", "", "", "", "", "", "", "Last Edit", "2026-11-03"],
      ["Brand", "Porsche", "", "", "", "Engine Number:", "270721.0"],
      ["Model", "992 Cup"],
      ["FIN", "WP0ZZZ99ZNS298233"],
      [],
      ["Part", "Manufacturer", "Model", "Expiry Date", "Production", "Manufacturer S/N", "FIA Sticker", "FIA Standard"],
      ["FL- Hom. Nr. EX.:", "FEV", "N-TEC2950R", "2025-01-03", "", "8865-21-3590", "AQ18925", "8865-2015"],
      ["Seatbelt", "Schroth", "", "2026.0", "", "DC2108440", "", "8853-2016"],
      ["Seat Bracket RH"],
      ["Seat Inlay", "Real Design", "N/A", "N/A"],
      ["Rollcage", "Thyssenkrupp", "60-1/67-S", "", "", "404.0"],
    ],
  };
  const [car] = parseCars([sheet, { name: "992 Cup N136", rows: [] }]).slice(0, 1);
  const today = "2026-11-03";
  it("finds the car details and every part", () => {
    expect([car.brand, car.model, car.fin, car.lastEdit]).toEqual(["Porsche", "992 Cup", "WP0ZZZ99ZNS298233", "2026-11-03"]);
    expect(car.parts.map((p) => [partName(p.part), p.expiry, p.required])).toEqual([
      ["Fire extinguisher", "2025-01-03", true],
      ["Seatbelt", "2026-12-31", true],
      ["Seat Bracket RH", null, true],
      ["Seat Inlay", null, false],
      ["Rollcage", null, false],
    ]);
  });
  it("an expired extinguisher means the car can't race; a missing date is flagged; info parts are ignored", () => {
    expect(car.parts.map((p) => partState(p, today))).toEqual(["expired", "due60", "missing", "na", "na"]);
    expect(carState(car, today)).toBe("expired");
  });
  it("an empty tab is flagged, not skipped", () => {
    const empty = parseCars([{ name: "992 Cup N136", rows: [] }])[0];
    expect([empty.empty, carState(empty, today)]).toEqual([true, "missing"]);
  });
});

describe("is a car legal for an event", () => {
  const car = parseCars([{ name: "R36", rows: [["Part", "Manufacturer", "Model", "Expiry Date"], ["FL- Hom. Nr. EX.:", "FEV", "", "2026-11-20"], ["Seatbelt", "Schroth", "", "2026.0"], ["Seat Bracket RH"], ["Racing Net I Door", "", "", "2027.0"]] }])[0];
  it("a part that expires before the first day stops the car", async () => {
    const { carCheck } = await import("./fleet");
    const c = carCheck(car, "R36", "2026-11-26", "2026-11-29");
    expect(c.ok).toBe(false);
    expect(c.blockers).toEqual([{ part: "Fire extinguisher", expiry: "2026-11-20", why: "expired" }]);
  });
  it("in date for the event, but running out soon after, is a warning; a blank seat bracket date isn't a blocker", async () => {
    const { carCheck } = await import("./fleet");
    const c = carCheck(car, "R36", "2026-11-12", "2026-11-15");
    expect(c.ok).toBe(true);
    expect(c.warnings.map((w) => w.part)).toEqual(["Fire extinguisher"]);
  });
  it("expiring during the event also stops it; an unknown car can't be cleared", async () => {
    const { carCheck } = await import("./fleet");
    expect(carCheck(car, "R36", "2026-11-19", "2026-11-22").blockers[0].why).toBe("expires during the event");
    expect(carCheck(undefined, "X1", "2026-11-19", "2026-11-22").ok).toBe(false);
  });
});
