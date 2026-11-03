import { requireSession } from "@/lib/session";
import { env } from "@/lib/env";
import { addDaysYmd } from "@/lib/verify";
import { fleetStatus, expiryTasks, renewalOwner } from "@/jobs/fleet";
import { staffList, nameOf } from "@/jobs/asks";
import { listConnections } from "@/connectors/vault";
import { scannedMailboxes } from "@/jobs/ingest";
import { chaseText, whatsappLink, gmailComposeLink } from "@/lib/chase";
import { partName, lc, type PartState } from "@/lib/fleet";
import Expiry, { type CarRow, type Timeline, type View } from "./Expiry";

export const dynamic = "force-dynamic";

const fmt = (d: string, precision: string | null) =>
  precision === "year" ? `end of ${d.slice(0, 4)}` : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...(precision === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" }) }).format(new Date(d + "T12:00:00Z"));
const dayShort = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(d + "T12:00:00Z"));
const monthOf = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(d + "T12:00:00Z"));
const when = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);

function stateText(s: PartState, w: string | null): string {
  if (s === "expired") return `expired ${w}`;
  if (s === "due30" || s === "due60" || s === "due90") return `expires ${w}`;
  if (s === "missing") return "no date in the sheet";
  if (s === "ok") return `in date until ${w}`;
  return "";
}

export default async function ExpiryPage() {
  await requireSession();
  const f = await fleetStatus();
  if (!f) return <div className="space-y-4"><h1 className="text-2xl font-bold">Expiry</h1><p className="text-neutral-500">The vehicle data sheet hasn&apos;t been read yet. It&apos;s read every 3 hours.</p></div>;
  const [tasks, ownerEmail, staff] = await Promise.all([expiryTasks(), renewalOwner(), staffList()]);
  const owner = { email: ownerEmail, name: nameOf(ownerEmail, staff), phone: staff.find((s) => s.email.toLowerCase() === ownerEmail)?.phone ?? null };
  const mailbox = scannedMailboxes(await listConnections("google"))[0]?.label ?? "";
  const taskFor = (tab: string, part: string, expiry: string | null) => tasks.find((t) => t.meta?.kind === "expiry" && t.meta.tab === tab && t.meta.part === part && t.meta.expiry === expiry && ["waiting", "replied"].includes(t.status));
  const followUp = (tab: string, part: string, expiry: string | null) => {
    const t = taskFor(tab, part, expiry);
    if (!t) return null;
    return `With ${nameOf(t.person, staff)}${t.chaseCount ? `, chased ${t.chaseCount}× (last ${new Intl.DateTimeFormat("en-GB", { timeZone: env.timezone, day: "numeric", month: "short" }).format(t.lastChasedAt!)})` : ", not chased yet"}`;
  };

  const cars: CarRow[] = f.cars.map((x) => {
    const parts = x.parts.map((p) => {
      const w = p.expiry ? fmt(p.expiry, p.precision) : null;
      return { name: p.name, when: w, state: p.state, text: stateText(p.state, w), info: !p.required, follow: ["expired", "due30", "due60"].includes(p.state) ? followUp(x.car.tab, p.part, p.expiry) : null };
    });
    const bad = parts.filter((p) => ["expired", "due30", "due60"].includes(p.state));
    const next = x.parts.filter((p) => p.required && p.expiry && p.expiry >= f.today).sort((a, b) => a.expiry!.localeCompare(b.expiry!))[0];
    const line = x.car.empty
      ? "Nothing filled in for this car yet"
      : bad.length
        ? bad.slice(0, 3).map((p) => `${p.name} ${p.text}`).join(" · ") + (bad.length > 3 ? ` · and ${bad.length - 3} more` : "")
        : next
          ? `All in date. Next: ${lc(next.name)} ${fmt(next.expiry!, next.precision)}`
          : "No dates to check";
    return { tab: x.car.tab, what: [x.car.brand.replace("Dr. Ing. h.c. F. Porsche AG", "Porsche"), x.car.model].filter(Boolean).join(" "), fin: x.car.fin, startNo: x.car.startNo.replace(/^#+/, "#"), lastEdit: x.car.lastEdit, state: x.state, line, parts };
  });

  // The next 12 months, month by month.
  const horizon = addDaysYmd(f.today, 365);
  const upcoming = f.cars
    .flatMap((x) => x.parts.filter((p) => p.required && p.expiry && p.expiry >= f.today && p.expiry <= horizon).map((p) => ({ car: x.car.tab, part: p.name, date: p.expiry!, state: p.state, days: Math.round((Date.parse(p.expiry!) - Date.parse(f.today)) / 86_400_000), follow: followUp(x.car.tab, p.part, p.expiry) })))
    .sort((a, b) => a.date.localeCompare(b.date));
  const timeline: Timeline = [];
  for (const u of upcoming) {
    const m = monthOf(u.date);
    let g = timeline.find((t) => t.month === m);
    if (!g) timeline.push((g = { month: m, rows: [] }));
    g.rows.push({ car: u.car, part: u.part, date: dayShort(u.date), days: u.days, state: u.state, follow: u.follow });
  }

  // One message to whoever renews parts: everything expired and expiring.
  const openParts = tasks.filter((t) => t.status === "waiting" && t.meta?.kind === "expiry");
  const chase = openParts.length
    ? chaseText(owner.name, openParts.map((t) => {
        const m = t.meta as { tab: string; part: string; expiry: string };
        const name = partName(m.part);
        return { what: t.what, asked: "", due: dayShort(m.expiry), late: m.expiry < f.today, expiry: { car: m.tab, part: name, expired: m.expiry < f.today } };
      }))
    : null;
  const gapsText = f.problems.length ? `Hi ${owner.name}, the vehicle data sheet has a few gaps:\n\n${f.problems.map((p) => `- ${p}`).join("\n")}\n\nCan you fill these in when you get a chance? Thanks` : null;

  const view: View = {
    sheetName: f.snap.sheetName,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${f.snap.sheetId}/edit`,
    changed: `${f.snap.modifiedBy ? `last changed by ${f.snap.modifiedBy}, ` : ""}${when(new Date(f.snap.modifiedTime))}`,
    tiles: {
      cantRace: cars.filter((c) => c.state === "expired").length,
      in30: f.cars.flatMap((x) => x.parts).filter((p) => p.state === "due30").length,
      in90: f.cars.flatMap((x) => x.parts).filter((p) => ["due30", "due60", "due90"].includes(p.state)).length,
      missing: f.cars.flatMap((x) => x.parts).filter((p) => p.state === "missing").length + f.cars.filter((x) => x.car.empty).length,
    },
    owner,
    staff: staff.map((s) => ({ name: s.name, email: s.email.toLowerCase() })),
    chase: chase ? { ids: openParts.map((t) => t.id), text: chase, whatsapp: whatsappLink(chase, owner.phone), email: gmailComposeLink(mailbox, owner.email, "Car parts to renew", chase) } : null,
    gaps: f.problems,
    gapsChase: gapsText ? { whatsapp: whatsappLink(gapsText, owner.phone), text: gapsText } : null,
    renewed: tasks.filter((t) => t.status === "done" && t.replyFrom === "sheet").map((t) => t.replySnippet ?? t.what).slice(0, 10),
  };

  return <Expiry view={view} cars={cars} timeline={timeline} />;
}
