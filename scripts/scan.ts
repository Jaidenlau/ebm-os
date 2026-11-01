// npm run scan -- --q "subject:Monza"      dry run: shows what would be found, writes nothing
// npm run scan -- --id <gmailMessageId>    dry run on one email
// npm run scan -- --real                   real run of the normal 5-minute cycle (dev: no calendar writes)
import "dotenv/config";
import { ingest } from "@/jobs/ingest";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const real = process.argv.includes("--real");
  const report = await ingest({ dryRun: !real, windowQuery: arg("q"), onlyMessageId: arg("id"), budgetMs: 15 * 60_000 });
  console.log("\n", JSON.stringify(report, null, 1));
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
