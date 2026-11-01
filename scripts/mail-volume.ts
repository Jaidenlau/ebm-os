// One-off: how much mail does the principal get? Prints counts for the last 7 days.
import "dotenv/config";
import { listMessageIds } from "@/connectors/google";

async function count(conn: string, q: string) {
  return (await listMessageIds(conn, q, 5000)).length;
}

async function main() {
  const conn = "google:earlbambermotorsport@gmail.com";
  const qs = [
    "newer_than:7d",
    "newer_than:7d category:primary",
    "newer_than:7d category:updates",
    "newer_than:7d category:promotions",
    "newer_than:7d category:social",
    "newer_than:7d category:forums",
    "newer_than:7d has:attachment",
    "newer_than:30d (invoice OR bill OR statement OR remittance OR \"payment due\" OR \"amount due\")",
  ];
  for (const q of qs) console.log(String(await count(conn, q)).padStart(5), q);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
