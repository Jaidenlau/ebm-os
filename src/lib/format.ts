export function fmtWhen(start: Date, end: Date | null, allDay: boolean, zone: string): string {
  const d = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
  const t = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (allDay) return d.format(start);
  const sameDay = end && d.format(start) === d.format(end);
  if (!end) return `${d.format(start)}, ${t.format(start)}`;
  if (sameDay) return `${d.format(start)}, ${t.format(start)} to ${t.format(end)}`;
  return `${d.format(start)} ${t.format(start)} to ${d.format(end)} ${t.format(end)}`;
}

export function zoneShort(zone: string): string {
  const city = zone.split("/").pop() ?? zone;
  return city.replace(/_/g, " ");
}

export const KIND_LABEL: Record<string, string> = {
  session: "Track",
  travel: "Travel",
  deadline: "Deadline",
  meeting: "Meeting",
  other: "Other",
};
