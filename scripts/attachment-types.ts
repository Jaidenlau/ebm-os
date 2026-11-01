// One-off: which attachment types does the principal receive? Last 21 days.
import "dotenv/config";
import { listMessageIds, getMessage, flatten } from "@/connectors/google";

async function main() {
  const conn = "google:earlbambermotorsport@gmail.com";
  const ids = await listMessageIds(conn, "newer_than:21d has:attachment -in:sent", 1000);
  const counts: Record<string, number> = {};
  for (const id of ids) {
    const m = await getMessage(conn, id);
    for (const a of flatten(m).attachments) {
      const ext = (a.name.split(".").pop() ?? "").toLowerCase();
      const k = `${ext} (${a.mime})`;
      counts[k] = (counts[k] ?? 0) + 1;
    }
  }
  console.log(`${ids.length} emails with attachments`);
  for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
