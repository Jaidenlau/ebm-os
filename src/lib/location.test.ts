import { describe, it, expect } from "vitest";
import { locate, ownFlightRoute } from "./location";

const f = (title: string, start: string, end: string) => ({ title, start: new Date(start), end: new Date(end) });

describe("where Earl is, from his flights", () => {
  const flights = [
    f("✈ LHR​→​BNA • BA 223", "2026-10-31T13:10:00Z", "2026-10-31T22:40:00Z"),
    f("Frederik: ✈ CLT​→​MIA • AA 2185", "2026-11-02T23:07:00Z", "2026-11-03T01:15:00Z"),
    f("✈ BNA​→​LHR • BA 222", "2026-11-04T00:40:00Z", "2026-11-04T08:50:00Z"),
  ];
  it("the last flight of his that has landed sets the clock; someone else's flight doesn't", () => {
    const w = locate(flights, new Date("2026-11-03T12:00:00Z"), "Asia/Singapore");
    expect([w.place, w.zone, w.code, w.source]).toEqual(["Nashville", "America/Chicago", "BNA", "flight"]);
  });
  it("once the next flight lands, he's somewhere else", () => {
    expect(locate(flights, new Date("2026-11-04T10:00:00Z"), "Asia/Singapore").place).toBe("London");
  });
  it("drove somewhere after landing: his next flight out shows where he is", () => {
    const w = locate([f("✈ LHR→IND • BA 1", "2026-10-28T20:00:00Z", "2026-10-29T04:07:00Z"), f("✈ BNA→LHR • BA 222", "2026-11-04T00:40:00Z", "2026-11-04T08:50:00Z")], new Date("2026-11-03T12:00:00Z"), "Asia/Singapore");
    expect([w.place, w.code]).toEqual(["Nashville", "BNA"]);
  });
  it("no flights: his base", () => {
    expect(locate([], new Date(), "Asia/Singapore")).toMatchObject({ zone: "Asia/Singapore", source: "home" });
  });
  it("reads the usual ways a flight is written", () => {
    expect(ownFlightRoute("Flight BNA-ATL DL1693")).toEqual({ from: "BNA", to: "ATL" });
    expect(ownFlightRoute("SIN → AKL NZ3")).toEqual({ from: "SIN", to: "AKL" });
    expect(ownFlightRoute("Jack: ✈ LCY→LIN • BA 7303")).toBeNull();
  });
});
