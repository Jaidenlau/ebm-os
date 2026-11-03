import { requireSession } from "@/lib/session";
import { listEvents, suggestedEvents } from "@/jobs/events";
import { fleetStatus, renewalOwner } from "@/jobs/fleet";
import { staffList, nameOf } from "@/jobs/asks";
import { chaseText, whatsappLink } from "@/lib/chase";
import Events, { type EventView } from "./Events";

export const dynamic = "force-dynamic";

const d = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const dShort = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(ymd + "T12:00:00Z"));

export default async function EventsPage() {
  await requireSession();
  const [events, fleet, staff, ownerEmail] = await Promise.all([listEvents(), fleetStatus().catch(() => null), staffList(), renewalOwner()]);
  const owner = { name: nameOf(ownerEmail, staff), phone: staff.find((s) => s.email.toLowerCase() === ownerEmail)?.phone ?? null };
  const cars = (fleet?.cars ?? []).map((c) => ({ tab: c.car.tab, what: [c.car.brand.replace("Dr. Ing. h.c. F. Porsche AG", "Porsche"), c.car.model].filter(Boolean).join(" ") }));
  const suggestions = await suggestedEvents(events).catch(() => []);

  const views: EventView[] = events.map((e) => {
    const blockers = e.checks.filter((c) => !c.ok);
    const fix = blockers.flatMap((c) => c.blockers.filter((b) => b.expiry).map((b) => ({ what: `${c.tab}: renew ${b.part.toLowerCase()}`, asked: "", due: d(e.startDate), late: true, expiry: { car: c.tab, part: b.part, expired: true } })));
    const text = fix.length ? chaseText(owner.name, fix).replace("Car parts to renew, then please update the vehicle data sheet:", `These must be renewed before ${e.name} (${d(e.startDate)}), then please update the vehicle data sheet:`) : null;
    return {
      id: e.id,
      name: e.name,
      series: e.series,
      venue: e.venue,
      startDate: e.startDate,
      endDate: e.endDate,
      when: e.startDate === e.endDate ? d(e.startDate) : `${d(e.startDate)} to ${d(e.endDate)}`,
      daysAway: e.daysAway,
      status: e.status,
      notes: e.notes,
      cars: e.cars,
      crew: e.crew,
      checks: e.checks.map((c) => ({ tab: c.tab, ok: c.ok, problems: c.blockers.map((b) => `${b.part} ${b.why}${b.expiry ? ` (${dShort(b.expiry)})` : ""}`), warnings: c.warnings.map((w) => `${w.part} expires ${dShort(w.expiry)}, soon after`) })),
      blocked: e.blocked,
      warned: e.warned,
      chase: text ? { text, whatsapp: whatsappLink(text, owner.phone), to: owner.name } : null,
    };
  });

  return (
    <Events
      events={views}
      cars={cars}
      staff={staff.map((s) => ({ name: s.name, email: s.email.toLowerCase() }))}
      suggestions={suggestions.map((s) => ({ ...s, when: s.start === s.end ? d(s.start) : `${d(s.start)} to ${d(s.end)}` }))}
    />
  );
}
