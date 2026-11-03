// Dry run of "Needs you": reads the last N hours of Earl's inbox and prints the priority it would give.
// Nothing is saved. Usage: AI_MODEL=claude-haiku-5-5 npx tsx scripts/triage-dry.ts [hours]
import "dotenv/config";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { scannedMailboxes } from "@/jobs/ingest";
import { isAutomated, triageEmail } from "@/lib/triage";
import { ownWords } from "@/lib/asks";
import { usage, costUsd } from "@/lib/ai-usage";

(async () => {
  const hours = Number(process.argv[2] ?? 48);
  const conn = scannedMailboxes(await listConnections("google"))[0];
  const ids = await google.listMessageIds(conn.id, `newer_than:${Math.ceil(hours / 24)}d -in:sent -in:drafts -in:chats`, 300);
  const tally: Record<string, number> = {};
  for (const id of ids) {
    const m = await google.getMessage(conn.id, id);
    const from = google.header(m, "from");
    const subject = google.header(m, "subject");
    if (isAutomated(from, subject)) { tally.rule = (tally.rule ?? 0) + 1; console.log(`  rule P3 | ${from.slice(0, 40)} | ${subject.slice(0, 60)}`); continue; }
    const { own, earlier } = ownWords(google.flatten(m).text);
    const t = await triageEmail({ from, to: google.header(m, "to"), subject, receivedAt: new Date(Number(m.internalDate)), text: own.slice(0, 4000), earlier: earlier.slice(0, 1500), attachments: [], found: [], contacts: [] });
    tally[t.priority] = (tally[t.priority] ?? 0) + 1;
    console.log(`${t.priority}${t.needsYou ? "*" : " "} | ${from.slice(0, 40)} | ${subject.slice(0, 60)}\n      ${t.why}${t.dueDate ? ` (by ${t.dueDate})` : ""} -> ${t.actions.map((a) => `${a.label}${a.who ? ` [${a.who}]` : ""}`).join(" / ")}`);
  }
  const cost = Object.keys(usage).reduce((s, k) => s + (costUsd(k) ?? 0), 0);
  console.log(`\n${ids.length} emails`, tally, `cost $${cost.toFixed(4)}`);
  process.exit(0);
})();
