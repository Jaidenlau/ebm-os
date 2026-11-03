import type { Sheet } from "./xlsx";
import { addDaysYmd } from "./verify";

// Fleet compliance from EBM_Asia_VehicleData_Master: one tab per chassis, a "Part | Manufacturer | Model |
// Expiry Date | ..." table of homologated safety parts. An expired part means the car cannot race.

export type Part = { part: string; manufacturer: string; model: string; expiryRaw: string; expiry: string | null; precision: "day" | "month" | "year" | null; serial: string; fiaStandard: string; required: boolean };
export type Car = { tab: string; brand: string; model: string; category: string; fin: string; startNo: string; lastEdit: string | null; parts: Part[]; empty: boolean };
export type PartState = "expired" | "due30" | "due60" | "due90" | "ok" | "missing" | "na";

// Parts that carry an FIA expiry and must be in date for the car to race.
const REQUIRED = [/^fl\b|extinguish/i, /^seat$/i, /^seat bracket/i, /seat ?belt|harness/i, /racing net|window net/i, /ft3|fuel (tank|cell)/i];
export const isRequired = (part: string) => REQUIRED.some((re) => re.test(part.trim()));

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12

// "2027-04-01" | "2034.0" | "2034" | "APRIL 2031" | "July 2026" | "12/2026" | "x" | "N/A" | "?" -> a date.
// Year only means the end of that year (how FIA labels work); month and year means the end of that month.
export function parseExpiry(raw: string): { date: string | null; precision: Part["precision"]; na: boolean } {
  const s = raw.trim();
  if (!s || /^(x|\?|-|tbc|tba|t\.b\.a\.?)$/i.test(s)) return { date: null, precision: null, na: false };
  if (/^n\/?a$/i.test(s) || /not applicable/i.test(s)) return { date: null, precision: null, na: true };
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return { date: s, precision: "day", na: false };
  m = s.match(/^(\d{4})(?:\.0+)?$/);
  if (m && +m[1] >= 2000 && +m[1] <= 2100) return { date: `${m[1]}-12-31`, precision: "year", na: false };
  m = s.match(/^([a-z]{3,9})\.?\s*(\d{4})$/i);
  if (m) {
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mi >= 0) return { date: `${m[2]}-${String(mi + 1).padStart(2, "0")}-${String(lastDay(+m[2], mi + 1)).padStart(2, "0")}`, precision: "month", na: false };
  }
  m = s.match(/^(\d{1,2})\s*[/.-]\s*(\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return { date: `${m[2]}-${m[1].padStart(2, "0")}-${String(lastDay(+m[2], +m[1])).padStart(2, "0")}`, precision: "month", na: false };
  m = s.match(/^(\d{1,2})\s*\/\s*(\d{2})$/); // "10/27" = October 2027
  if (m && +m[1] >= 1 && +m[1] <= 12) { const y = 2000 + +m[2]; return { date: `${y}-${m[1].padStart(2, "0")}-${String(lastDay(y, +m[1])).padStart(2, "0")}`, precision: "month", na: false }; }
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/); // dd/mm/yyyy (Europe, as the team writes them)
  if (m && +m[2] <= 12) return { date: `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`, precision: "day", na: false };
  return { date: null, precision: null, na: false };
}

const cell = (r: string[] | undefined, i: number) => (r?.[i] ?? "").trim();
const clean = (s: string) => s.replace(/\.0$/, "").replace(/^\*|\*$/g, "").trim();

// Finds a labelled value anywhere in the header block ("Brand" -> the next filled cell to its right).
function labelled(rows: string[][], re: RegExp): string {
  for (const r of rows) {
    for (let i = 0; i < r.length; i++) {
      if (re.test(cell(r, i))) {
        for (let j = i + 1; j < Math.min(r.length, i + 3); j++) if (cell(r, j)) return clean(cell(r, j));
        return "";
      }
    }
  }
  return "";
}

export function parseCars(sheets: Sheet[]): Car[] {
  const cars: Car[] = [];
  for (const s of sheets) {
    const rows = s.rows;
    const filled = rows.filter((r) => r.some((x) => x?.trim()));
    const head = rows.findIndex((r) => /^part$/i.test(cell(r, 0)) && r.some((x) => /expiry/i.test(x ?? "")));
    const car: Car = { tab: s.name, brand: "", model: "", category: "", fin: "", startNo: "", lastEdit: null, parts: [], empty: filled.length === 0 };
    if (!filled.length) { cars.push(car); continue; }
    const top = head > 0 ? rows.slice(0, head) : rows.slice(0, 15);
    car.brand = labelled(top, /^brand$/i);
    car.model = labelled(top, /^model$/i);
    car.category = labelled(top, /^category$/i);
    car.fin = labelled(top, /^fin$/i);
    car.startNo = labelled(top, /^start no/i) || cell(top.find((r) => /^start no\.?:?\s*\S/i.test(cell(r, 0))), 0).replace(/^start no\.?:?\s*/i, "");
    car.lastEdit = labelled(top, /^last edit$/i) || null;
    if (head >= 0) {
      const h = rows[head].map((x) => (x ?? "").toLowerCase());
      const col = (re: RegExp, fb: number) => { const i = h.findIndex((x) => re.test(x)); return i >= 0 ? i : fb; };
      const cMan = col(/manufacturer$/, 1), cModel = col(/^model$/, 2), cExp = col(/expiry/, 3), cSerial = col(/s\/n|serial/, 5), cStd = col(/fia standard/, 7);
      for (const r of rows.slice(head + 1)) {
        const part = cell(r, 0).replace(/:$/, "").trim();
        if (!part) continue;
        const raw = cell(r, cExp);
        const e = parseExpiry(raw);
        car.parts.push({ part, manufacturer: clean(cell(r, cMan)), model: clean(cell(r, cModel)), expiryRaw: raw, expiry: e.date, precision: e.precision, serial: clean(cell(r, cSerial)).replace(/^s\/n:\s*/i, ""), fiaStandard: clean(cell(r, cStd)), required: isRequired(part) && !e.na });
      }
    }
    cars.push(car);
  }
  return cars;
}

export function partState(p: Part, today: string): PartState {
  if (!p.expiry) return p.required ? "missing" : "na";
  if (p.expiry < today) return "expired";
  if (p.expiry <= addDaysYmd(today, 30)) return "due30";
  if (p.expiry <= addDaysYmd(today, 60)) return "due60";
  if (p.expiry <= addDaysYmd(today, 90)) return "due90";
  return "ok";
}

export const RANK: Record<PartState, number> = { expired: 0, due30: 1, due60: 2, missing: 3, due90: 4, ok: 5, na: 6 };

export function carState(c: Car, today: string): PartState {
  if (c.empty) return "missing";
  const states = c.parts.filter((p) => p.required).map((p) => partState(p, today));
  return states.sort((a, b) => RANK[a] - RANK[b])[0] ?? "missing";
}

// Friendly part names for people who don't read FIA codes.
export function partName(p: string): string {
  if (/^fl\b|extinguish/i.test(p)) return "Fire extinguisher";
  if (/ft3/i.test(p)) return "FT3 fuel tank";
  if (/seat ?belt/i.test(p)) return "Seatbelt";
  if (/racing net i door/i.test(p)) return "Door net";
  if (/racing net i middle/i.test(p)) return "Centre net";
  return p.replace(/\s+I\s+/g, " ").trim();
}

// "Fire extinguisher" -> "fire extinguisher", but "FT3 fuel tank" stays as it is.
export const lc = (s: string) => s.replace(/^([A-Z])(?=[a-z])/, (c) => c.toLowerCase());

// Is this car legal for an event? Every required part must still be in date on the first day; anything
// running out within 30 days after the event is worth a warning (it can't be renewed at the track).
export type CarCheck = { tab: string; ok: boolean; blockers: { part: string; expiry: string | null; why: string }[]; warnings: { part: string; expiry: string }[]; unknown: boolean };

export function carCheck(car: Car | undefined, tab: string, start: string, end: string): CarCheck {
  if (!car) return { tab, ok: false, blockers: [{ part: "Details", expiry: null, why: "missing from the vehicle data sheet" }], warnings: [], unknown: true };
  if (car.empty) return { tab, ok: false, blockers: [{ part: "Details", expiry: null, why: "missing from the vehicle data sheet" }], warnings: [], unknown: true };
  const blockers: CarCheck["blockers"] = [];
  const warnings: CarCheck["warnings"] = [];
  for (const p of car.parts) {
    if (!p.required) continue;
    if (!p.expiry) {
      // A missing date on a seat bracket is a gap in the sheet, not a reason to stop the car; a missing
      // date on the extinguisher, belts, nets, tank or seat is.
      if (/extinguish|^fl\b|belt|net|ft3|tank|^seat$/i.test(p.part)) blockers.push({ part: partName(p.part), expiry: null, why: "no expiry date in the sheet" });
      continue;
    }
    if (p.expiry < start) blockers.push({ part: partName(p.part), expiry: p.expiry, why: "expired" });
    else if (p.expiry <= end) blockers.push({ part: partName(p.part), expiry: p.expiry, why: "expires during the event" });
    else if (p.expiry <= addDaysYmd(end, 30)) warnings.push({ part: partName(p.part), expiry: p.expiry });
  }
  return { tab, ok: blockers.length === 0, blockers, warnings, unknown: false };
}
