// npm run scan              -> scan recent mail, store pending items
// npm run scan -- --dry     -> show what would be extracted, store nothing
// npm run scan -- --q "from:grace subject:BCN" --dry
// npm run scan -- --id <gmailMessageId> --dry
import "dotenv/config";
import { scanInbox } from "@/jobs/scan-inbox";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const report = await scanInbox({
    dryRun: process.argv.includes("--dry"),
    query: arg("q"),
    onlyMessageId: arg("id"),
    max: Number(arg("max") ?? 40),
  });
  console.log("\nSummary");
  for (const r of report) console.log(`  ${r.items} items, ${r.dropped} dropped  | ${r.subject}${r.skipped ? "  (" + r.skipped + ")" : ""}`);
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
