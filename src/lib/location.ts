import { airportZone } from "./airports";

// Where Earl is, from his own flights: the last flight that has landed says which city (and clock)
// he's on. Other people's flights in his calendar ("Frederik: ✈ CLT→MIA") don't count.

export type Whereabouts = { zone: string; place: string; code: string | null; since: string; source: "flight" | "manual" | "home"; basis?: "landed" | "departs" };
export type Flight = { title: string; start: Date; end: Date | null };

const CITY: Record<string, string> = {
  BNA: "Nashville", ATL: "Atlanta", JFK: "New York", EWR: "New York", LGA: "New York", MIA: "Miami", CLT: "Charlotte", ORD: "Chicago", DFW: "Dallas", IAH: "Houston", AUS: "Austin", LAX: "Los Angeles", SFO: "San Francisco", LAS: "Las Vegas", IND: "Indianapolis", DEN: "Denver", SEA: "Seattle", MCO: "Orlando", DAB: "Daytona", PHX: "Phoenix", BOS: "Boston", IAD: "Washington", YYZ: "Toronto", YVR: "Vancouver",
  LHR: "London", LGW: "London", LCY: "London", STN: "London", LTN: "London", MAN: "Manchester", BHX: "Birmingham", EDI: "Edinburgh",
  LIN: "Milan", MXP: "Milan", BGY: "Milan", FCO: "Rome", BLQ: "Bologna", VCE: "Venice", NCE: "Nice", MRS: "Marseille", CDG: "Paris", ORY: "Paris", BCN: "Barcelona", MAD: "Madrid", VLC: "Valencia", LIS: "Lisbon", FAO: "Faro", PMI: "Mallorca",
  FRA: "Frankfurt", MUC: "Munich", STR: "Stuttgart", DUS: "Düsseldorf", CGN: "Cologne", HAM: "Hamburg", BER: "Berlin", NUE: "Nuremberg", AMS: "Amsterdam", BRU: "Brussels", ZRH: "Zurich", GVA: "Geneva", VIE: "Vienna", CPH: "Copenhagen", ARN: "Stockholm", OSL: "Oslo", HEL: "Helsinki", PRG: "Prague", BUD: "Budapest", WAW: "Warsaw", ATH: "Athens", IST: "Istanbul",
  DXB: "Dubai", AUH: "Abu Dhabi", DOH: "Doha", BAH: "Bahrain", RUH: "Riyadh", JED: "Jeddah",
  SIN: "Singapore", KUL: "Kuala Lumpur", BKK: "Bangkok", HKG: "Hong Kong", MFM: "Macau", TPE: "Taipei", NRT: "Tokyo", HND: "Tokyo", KIX: "Osaka", NGO: "Nagoya", ICN: "Seoul", PVG: "Shanghai", SHA: "Shanghai", PEK: "Beijing", PKX: "Beijing", CAN: "Guangzhou", SZX: "Shenzhen", CGK: "Jakarta", DPS: "Bali", MNL: "Manila", SGN: "Ho Chi Minh City", HAN: "Hanoi", DEL: "Delhi", BOM: "Mumbai",
  SYD: "Sydney", MEL: "Melbourne", BNE: "Brisbane", ADL: "Adelaide", PER: "Perth", OOL: "Gold Coast", AKL: "Auckland", CHC: "Christchurch", WLG: "Wellington", ZQN: "Queenstown", PMR: "Palmerston North", NPE: "Napier",
  GRU: "São Paulo", EZE: "Buenos Aires", MEX: "Mexico City",
};

export const placeOf = (code: string, zone: string) => CITY[code] ?? zone.split("/").pop()!.replace(/_/g, " ");

// "✈ BNA​→​LHR • BA 222" (zero-width spaces and all). Not "Frederik: ✈ ...", which is someone else's flight.
export function ownFlightRoute(title: string): { from: string; to: string } | null {
  const t = title.replace(/[​-‍﻿]/g, "");
  if (/^\s*[\p{L}][\p{L} .'-]{0,30}:\s/u.test(t)) return null; // "Name: ..." = someone else
  const m = t.match(/\b([A-Z]{3})\s*(?:→|->|–|-|>|to)\s*([A-Z]{3})\b/);
  return m ? { from: m[1], to: m[2] } : null;
}

// His next flight within 2 days says where he is now (he drove there, or is about to leave from there);
// otherwise the last flight that landed.
export function locate(flights: Flight[], now: Date, home: string): Whereabouts {
  let best: { at: Date; to: string; zone: string } | null = null;
  let next: { at: Date; from: string; zone: string } | null = null;
  for (const f of flights) {
    const r = ownFlightRoute(f.title);
    if (!r) continue;
    const landed = f.end ?? new Date(f.start.getTime() + 2 * 3600_000);
    const fromZone = airportZone(r.from);
    if (f.start > now && f.start.getTime() - now.getTime() <= 48 * 3600_000 && fromZone && (!next || f.start < next.at)) next = { at: f.start, from: r.from, zone: fromZone };
    const zone = airportZone(r.to);
    if (!zone || landed > now) continue;
    if (!best || landed > best.at) best = { at: landed, to: r.to, zone };
  }
  if (next && (!best || best.to !== next.from)) return { zone: next.zone, place: placeOf(next.from, next.zone), code: next.from, since: next.at.toISOString(), source: "flight", basis: "departs" };
  if (!best) return { zone: home, place: placeOf("", home), code: null, since: now.toISOString(), source: "home" };
  return { zone: best.zone, place: placeOf(best.to, best.zone), code: best.to, since: best.at.toISOString(), source: "flight", basis: "landed" };
}
