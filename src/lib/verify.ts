// Pure checks used to decide whether something the AI read can be trusted.
// Principle: a wrong date, time or amount is worse than a missing one.

// ---------- mailboxes ----------

// Fail closed: only addresses explicitly listed in SCAN_MAILBOXES are ever read, and Autoploy
// addresses are never read even if someone lists one by mistake.
export function isScannedMailbox(address: string, allowList = process.env.SCAN_MAILBOXES ?? ""): boolean {
  const a = address.trim().toLowerCase();
  if (!a || a.endsWith("@autoploy.us")) return false;
  const list = allowList.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(a);
}

// ---------- quotes ----------

export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[–—−]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function quoteFound(source: string, quote: string): boolean {
  const q = norm(quote);
  return q.length >= 4 && norm(source).includes(q);
}

// ---------- dates and times ----------

export function ymdInZone(d: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function hhmmInZone(d: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Every clock time written in a piece of text, as "HH:MM" (24h).
export function timesInText(text: string): string[] {
  const out = new Set<string>();
  const t = text.toLowerCase();
  const pad = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  // 12h: 9am, 9 am, 9:30pm, 9.30 p.m.
  for (const m of t.matchAll(/\b(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/g)) {
    let h = Number(m[1]) % 12;
    if (m[3].startsWith("p")) h += 12;
    out.add(pad(h, Number(m[2] ?? 0)));
  }
  // 24h: 09:30, 9.30, 14h30 (but not 06.11.2026)
  for (const m of t.matchAll(/(?<![\d.:])([01]?\d|2[0-3])[:.h]([0-5]\d)(?![\d]|\.\d|\s*(?:a\.?m|p\.?m))/g)) out.add(pad(Number(m[1]), Number(m[2])));
  // 1430hrs / 1430 hrs
  for (const m of t.matchAll(/\b([01]\d|2[0-3])([0-5]\d)\s*(?:hrs|hr|h)\b/g)) out.add(pad(Number(m[1]), Number(m[2])));
  return [...out];
}

const MONTHS: [RegExp, number][] = [
  [/^(jan|january|ene|enero|gennaio|janvier|januar)$/, 1],
  [/^(feb|febr|february|febrero|febbraio|fevrier|février|februar)$/, 2],
  [/^(mar|march|marzo|mars|marz|märz)$/, 3],
  [/^(apr|april|abril|aprile|avril)$/, 4],
  [/^(may|mayo|maggio|mai)$/, 5],
  [/^(jun|june|junio|giugno|juin|juni)$/, 6],
  [/^(jul|july|julio|luglio|juillet|juli)$/, 7],
  [/^(aug|august|agosto|aout|août)$/, 8],
  [/^(sep|sept|september|septiembre|setiembre|settembre|septembre)$/, 9],
  [/^(oct|october|octubre|ottobre|octobre|oktober)$/, 10],
  [/^(nov|november|noviembre|novembre)$/, 11],
  [/^(dec|december|diciembre|dicembre|decembre|décembre|dezember)$/, 12],
];
function monthNum(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  for (const [re, n] of MONTHS) if (re.test(w)) return n;
  return null;
}

// Candidate (day, month) pairs written in a piece of text. Ambiguous numeric dates give both readings.
export function dayMonthsInText(text: string): { d: number; m: number }[] {
  const out: { d: number; m: number }[] = [];
  const add = (d: number, m: number) => {
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12 && !out.some((x) => x.d === d && x.m === m)) out.push({ d, m });
  };
  const word = "([A-Za-zÀ-ÿ]{3,10}\\.?)";
  // 4 – 9 Nov (range: both ends)
  for (const x of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*[-–—]\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:de\\s+)?${word}`, "g"))) {
    const m = monthNum(x[3]);
    if (m) { add(Number(x[1]), m); add(Number(x[2]), m); }
  }
  // 6 November / 6th Nov / 6 de noviembre
  for (const x of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:de\\s+)?${word}`, "g"))) {
    const m = monthNum(x[2]);
    if (m) add(Number(x[1]), m);
  }
  // November 6 / Nov 6th
  for (const x of text.matchAll(new RegExp(`${word}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "g"))) {
    const m = monthNum(x[1]);
    if (m) add(Number(x[2]), m);
  }
  // 2026-11-06
  for (const x of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(Number(x[3]), Number(x[2]));
  // 06/11/2026 or 6.11.26: both readings
  for (const x of text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})\b/g)) {
    add(Number(x[1]), Number(x[2]));
    add(Number(x[2]), Number(x[1]));
  }
  return out;
}

export type Evidence = { ok: boolean; reason?: string; forceAllDay?: boolean; dropEnd?: boolean; capConfidence?: number };

// Weekday names written in the text (0 = Sunday), in the languages his documents come in.
const WEEKDAYS: [RegExp, number][] = [
  [/\b(sunday|sun|domenica|domingo|dimanche|sonntag)\b/i, 0],
  [/\b(monday|mon|luned[iì]|lunes|lundi|montag)\b/i, 1],
  [/\b(tuesday|tue|tues|marted[iì]|martes|mardi|dienstag)\b/i, 2],
  [/\b(wednesday|wed|mercoled[iì]|mi[eé]rcoles|mercredi|mittwoch)\b/i, 3],
  [/\b(thursday|thu|thur|thurs|gioved[iì]|jueves|jeudi|donnerstag)\b/i, 4],
  [/\b(friday|fri|venerd[iì]|viernes|vendredi|freitag)\b/i, 5],
  [/\b(saturday|sat|sabato|s[aá]bado|samedi|samstag)\b/i, 6],
];
export function weekdaysInText(text: string): number[] {
  return WEEKDAYS.filter(([re]) => re.test(text)).map(([, n]) => n);
}

// Does the quoted text actually support the date and time we are about to put in the calendar?
export function checkEvidence(input: {
  start: string; // local "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM"
  end: string | null;
  allDay: boolean;
  quote: string;
  dateQuote: string | null;
  dateQuoteFound: boolean;
}): Evidence {
  const res: Evidence = { ok: true };
  const [sDate, sTime] = input.start.split("T");
  const sd = Number(sDate.slice(8, 10));
  const sm = Number(sDate.slice(5, 7));

  // Date: must match what the document says, when the document says it.
  const dateText = input.dateQuote && input.dateQuoteFound ? input.dateQuote : input.quote;
  const cands = dayMonthsInText(dateText);
  if (cands.length) {
    if (!cands.some((c) => c.d === sd && c.m === sm)) return { ok: false, reason: `date ${sDate} not in "${dateText.slice(0, 60)}"` };
  } else {
    // No day and month written where the date was quoted (e.g. a "SATURDAY" heading): the day came from
    // context we could not check, so show it as (check). A weekday that contradicts the date is rejected.
    const wd = weekdaysInText(dateText);
    if (wd.length && !wd.includes(new Date(`${sDate}T12:00:00Z`).getUTCDay())) return { ok: false, reason: `${sDate} is not a ${dateText.slice(0, 30)}` };
    res.capConfidence = 79;
  }

  // Time: must be written in the quote. No time written means all-day. Never invent a time.
  if (!input.allDay && sTime) {
    const times = timesInText(input.quote);
    if (!times.length) {
      res.forceAllDay = true;
    } else if (!times.includes(sTime)) {
      return { ok: false, reason: `time ${sTime} not in "${input.quote.slice(0, 60)}"` };
    } else if (input.end && input.end.includes("T")) {
      const eTime = input.end.split("T")[1];
      if (!times.includes(eTime)) res.dropEnd = true;
    }
  }
  return res;
}

// ---------- money ----------

// Every number in a piece of text, reading thousands separators and decimal commas correctly.
export function amountsInText(text: string): number[] {
  const out: number[] = [];
  const t = text.replace(/[  ]/g, " ");
  for (const m of t.matchAll(/(\d{1,3}(?:[,.' ’]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(k|m|mn|million|thousand)?\b/gi)) {
    let s = m[1];
    const lastSep = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
    let decimals = "";
    if (lastSep >= 0 && s.length - lastSep - 1 <= 2 && /[.,]/.test(s[lastSep])) {
      decimals = s.slice(lastSep + 1);
      s = s.slice(0, lastSep);
    }
    const whole = s.replace(/[,.' ’]/g, "");
    let v = Number(`${whole}${decimals ? "." + decimals : ""}`);
    const mult = (m[2] ?? "").toLowerCase();
    if (mult === "k" || mult === "thousand") v *= 1_000;
    if (mult === "m" || mult === "mn" || mult === "million") v *= 1_000_000;
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

export function amountInText(amount: number, text: string): boolean {
  return amountsInText(text).some((v) => Math.abs(v - amount) < 0.006);
}

// Approximate USD rates, only used to decide what is "big" for alerts. Not for accounting.
const USD_PER: Record<string, number> = {
  USD: 1, EUR: 1.08, GBP: 1.27, AUD: 0.66, NZD: 0.6, SGD: 0.74, MYR: 0.21, HKD: 0.128, JPY: 0.0066, CNY: 0.14,
  THB: 0.028, CHF: 1.13, CAD: 0.73, AED: 0.27, QAR: 0.27, SAR: 0.27, INR: 0.012, IDR: 0.000062, PHP: 0.017,
  KRW: 0.00072, TWD: 0.031, MXN: 0.05, BRL: 0.18, ZAR: 0.055, SEK: 0.095, NOK: 0.093, DKK: 0.145, MOP: 0.124,
  BHD: 2.65, KWD: 3.25, OMR: 2.6, JOD: 1.41, ILS: 0.27, TRY: 0.03, AZN: 0.59, PLN: 0.25, CZK: 0.043,
  HUF: 0.0027, RON: 0.22, BGN: 0.55, ISK: 0.0072, ARS: 0.001, CLP: 0.0011, COP: 0.00025, PEN: 0.27,
  UYU: 0.025, VND: 0.00004, LKR: 0.0033, PKR: 0.0036, BDT: 0.0084, EGP: 0.02, MAD: 0.1, KES: 0.0077, NGN: 0.00065,
};

// "$", "US$", "A$", "RMB", "€"... -> ISO 4217. Returns null when it can't tell.
const SYMBOLS: Record<string, string> = {
  "$": "USD", US$: "USD", USD$: "USD", "A$": "AUD", AU$: "AUD", AUD$: "AUD", NZ$: "NZD", "HK$": "HKD", "S$": "SGD", SG$: "SGD",
  "C$": "CAD", CA$: "CAD", NT$: "TWD", RMB: "CNY", "CN¥": "CNY", "元": "CNY", "€": "EUR", "£": "GBP", "¥": "JPY", "円": "JPY",
  "R$": "BRL", "₹": "INR", "₩": "KRW", "₺": "TRY", RM: "MYR", "฿": "THB", "₱": "PHP", "Rp": "IDR", "zł": "PLN", "Kč": "CZK",
};
export function normalizeCurrency(c: string | null | undefined): string | null {
  if (!c) return null;
  const t = c.trim();
  return SYMBOLS[t] ?? SYMBOLS[t.toUpperCase()] ?? (/^[A-Za-z]{3}$/.test(t) ? t.toUpperCase() : null);
}
export function toUsd(amount: number | null, currency: string | null): number | null {
  if (amount == null || !currency) return null;
  const r = USD_PER[currency.toUpperCase()];
  return r ? amount * r : null;
}

// ---------- matching ----------

// "Monza Drivers Timetable - V2.pdf" and "...V1.pdf" are the same document family.
export function familyKey(sourceName: string): string | null {
  if (!sourceName || sourceName === "email body") return null;
  const k = sourceName
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/, "")
    .replace(/\b(v|ver|version|rev|revision|issue)\s*\.?\s*\d+(\.\d+)*\b/g, " ")
    .replace(/\b(draft|final|updated|update|amended|latest|new|copy)\b/g, " ")
    .replace(/\b\d{1,2}[-_.]\d{1,2}[-_.]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{8}\b/g, " ")
    .replace(/\(\d+\)/g, " ")
    .replace(/[_\-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return k.length >= 4 ? k : null;
}

const STOP = new Set(["the", "and", "for", "with", "from", "to", "of", "a", "an", "in", "at", "on", "check", "in", "out"]);
function tokens(s: string): Set<string> {
  return new Set(norm(s).replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w.length > 1 && !STOP.has(w)));
}
export function similarity(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.min(A.size, B.size);
}
export function flightNumbers(s: string): string[] {
  return [...s.toUpperCase().matchAll(/\b([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{2,4})\b/g)]
    .map((m) => m[1] + m[2])
    .filter((f) => !/^(FP|V|Q|R|P)\d/.test(f));
}
