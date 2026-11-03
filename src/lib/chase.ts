import { lc } from "./fleet";

// Chasing the team without typing: one short message per person listing everything still open,
// ready to send on WhatsApp (or email). Earl presses send; EBM OS never sends it for him.

export type ChaseItem = { what: string; asked: string; due: string | null; late: boolean; expiry?: { car: string; part: string; expired: boolean } };

export function chaseText(name: string, items: ChaseItem[]): string {
  const asks = items.filter((i) => !i.expiry);
  const parts = items.filter((i) => i.expiry);
  const lines: string[] = [`Hi ${name}, quick check on these:`];
  if (asks.length) {
    lines.push("");
    for (const i of asks) lines.push(`- ${i.what} (asked ${i.asked}${i.due ? `, ${i.late ? "was due" : "due"} ${i.due}` : ""})`);
  }
  if (parts.length) {
    const byCar = new Map<string, string[]>();
    for (const p of parts) byCar.set(p.expiry!.car, [...(byCar.get(p.expiry!.car) ?? []), `${lc(p.expiry!.part)} ${p.expiry!.expired ? "(expired)" : `(expires ${p.due})`}`]);
    lines.push("", "Car parts to renew, then please update the vehicle data sheet:");
    for (const [car, ps] of byCar) lines.push(`- ${car}: ${ps.join(", ")}`);
  }
  lines.push("", items.some((i) => i.late || i.expiry?.expired) ? "Can you update me today?" : "Can you give me an update when you can?", "Thanks");
  return lines.join("\n");
}

export function whatsappLink(text: string, phone?: string | null): string {
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function gmailComposeLink(mailbox: string, to: string, subject: string, body: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}&view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
