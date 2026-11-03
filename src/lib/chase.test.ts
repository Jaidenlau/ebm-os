import { describe, it, expect } from "vitest";
import { chaseText, whatsappLink } from "./chase";

describe("one chase message per person", () => {
  it("lists asks, then car parts grouped by car, and asks for an update today when something is late", () => {
    const t = chaseText("Andrew", [
      { what: "Check the shipping timeline with DSV", asked: "29 Oct", due: "30 Oct", late: true },
      { what: "N833: renew fire extinguisher", asked: "", due: "3 Jan", late: true, expiry: { car: "992Cup N833", part: "Fire extinguisher", expired: true } },
      { what: "N833: renew FT3 fuel tank", asked: "", due: "31 Jul", late: true, expiry: { car: "992Cup N833", part: "FT3 fuel tank", expired: true } },
      { what: "362: renew seatbelt", asked: "", due: "1 Dec", late: false, expiry: { car: "Merc GT3 Evo - 362", part: "Seatbelt", expired: false } },
    ]);
    expect(t).toBe(
      [
        "Hi Andrew, quick check on these:",
        "",
        "- Check the shipping timeline with DSV (asked 29 Oct, was due 30 Oct)",
        "",
        "Car parts to renew, then please update the vehicle data sheet:",
        "- 992Cup N833: fire extinguisher (expired), FT3 fuel tank (expired)",
        "- Merc GT3 Evo - 362: seatbelt (expires 1 Dec)",
        "",
        "Can you update me today?",
        "Thanks",
      ].join("\n"),
    );
  });
  it("opens the person's chat when we have their number, otherwise lets Earl pick the chat", () => {
    expect(whatsappLink("Hi", "+65 9123 4567")).toBe("https://wa.me/6591234567?text=Hi");
    expect(whatsappLink("Hi there", null)).toBe("https://wa.me/?text=Hi%20there");
  });
});
