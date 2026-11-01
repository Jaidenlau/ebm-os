// npx tsx scripts/export-secret.ts <connectionId> <key>  -> prints one field of a stored secret (local use only)
import "dotenv/config";
import { readSecret } from "@/connectors/vault";
async function main() {
  const [id, key] = process.argv.slice(2);
  const s = await readSecret<Record<string, string>>(id);
  process.stdout.write(String(s[key] ?? ""));
  process.exit(0);
}
main();
