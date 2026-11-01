// npm run dump -- --q "subject:Monza"  -> prints the text the AI sees for the first matching email
import "dotenv/config";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import { pdfText } from "@/lib/pdf";

function arg(name: string) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }

async function main() {
  const q = arg("q") ?? "newer_than:7d";
  for (const conn of await listConnections("google")) {
    const [id] = await google.listMessageIds(conn.id, q, 1);
    if (!id) continue;
    const m = await google.getMessage(conn.id, id);
    const { text, attachments } = google.flatten(m);
    console.log(`=== ${google.header(m, "subject")} | ${conn.label} | id ${id}\n--- body ---\n${text}\n`);
    for (const a of attachments) {
      if (!/pdf/i.test(a.mime + a.name)) { console.log(`--- ${a.name} (${a.mime}, skipped) ---`); continue; }
      const buf = await google.getAttachment(conn.id, id, a.id);
      console.log(`--- ${a.name} ---\n${(await pdfText(buf)).text}\n`);
    }
    break;
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
