// npm run brief              -> print today's brief
// npm run brief -- --send <to> --from <googleConnectionId>
import "dotenv/config";
import { buildBrief, briefText, sendBrief } from "@/jobs/brief";
function arg(n: string) { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; }
async function main() {
  const to = arg("send");
  if (to) { const b = await sendBrief(to, arg("from") ?? "google:jaiden@autoploy.us"); console.log(`sent to ${to}: ${b.today.length} today, ${b.tomorrow.length} tomorrow, ${b.added.count} added, ${b.newBills.length} bills`); }
  else console.log(briefText(await buildBrief()));
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
