// Dry run of the "Waiting on" reader: reads Earl's sent email to staff and prints what it would track.
// Nothing is saved. Usage: AI_MODEL=claude-haiku-5-5 npx tsx scripts/asks-dry.ts [days]
import "dotenv/config";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { scannedMailboxes } from "@/jobs/ingest";
import { DEFAULT_STAFF, ownWords, staffIn, extractAsks } from "@/lib/asks";
import { usage, costUsd } from "@/lib/ai-usage";

(async () => {
  const days = Number(process.argv[2] ?? 14);
  const conn = scannedMailboxes(await listConnections("google"))[0];
  const ids = (await google.listMessageIds(conn.id, `in:sent newer_than:${days}d`, 500)).reverse();
  const open: { id: string; thread: string; who: string; what: string; askedAt: Date }[] = [];
  let n = 0;
  for (const id of ids) {
    const m = await google.getMessage(conn.id, id);
    const to = google.header(m, "to");
    const cc = google.header(m, "cc");
    const staff = staffIn(`${to}, ${cc}`, DEFAULT_STAFF, [conn.label]);
    if (!staff.length) continue;
    n++;
    const { own, earlier, forwarded } = ownWords(google.flatten(m).text);
    const sentAt = new Date(Number(m.internalDate));
    const subject = google.header(m, "subject");
    const mine = open.filter((o) => o.thread === m.threadId);
    const r = await extractAsks({ subject, sentAt, to, cc, staff, open: mine, own, earlier, forwarded });
    console.log(`\n# ${sentAt.toISOString().slice(0, 10)} "${subject}" to ${staff.map((s) => s.name).join(", ")}${forwarded ? " [fwd]" : ""}`);
    for (const a of r.asks) {
      const who = a.people.map((p) => staff.find((s) => s.email === p)?.name ?? p).join(" + ");
      console.log(`  + ${who}: ${a.what}${a.due ? ` (due ${a.due})` : ""}${a.sameAs ? ` [same as ${a.sameAs}]` : ""}${a.fromForward ? " [from forward]" : ""}\n      "${a.quote.slice(0, 110)}"`);
      if (!a.sameAs) open.push({ id: `a${open.length + 1}`, thread: m.threadId, who, what: a.what, askedAt: sentAt });
    }
    for (const d of r.dropped) console.log(`  - dropped ${d.what}: ${d.reason}`);
    if (!r.asks.length && !r.dropped.length) console.log("  (no requests)");
  }
  const cost = Object.keys(usage).reduce((s, m) => s + (costUsd(m) ?? 0), 0);
  console.log(`\n${n} emails to staff. ${JSON.stringify(usage)} Cost: $${cost.toFixed(4)}`);
  process.exit(0);
})();
