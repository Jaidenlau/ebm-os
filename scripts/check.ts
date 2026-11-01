// npm run check  ->  tests every connection and prints a status line for each.
import "dotenv/config";
import { listConnections } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import * as hhdm from "@/connectors/hhdm";
import { env } from "@/lib/env";

const ok = (s: string) => console.log(`  OK   ${s}`);
const bad = (s: string) => console.log(`  FAIL ${s}`);

async function main() {
  console.log("EBM OS connection check\n");
  console.log(`Database: ${env.databaseUrl ? "Postgres" : "local file (" + env.localDataDir + ")"}`);

  console.log("\nGoogle");
  const gs = await listConnections("google");
  if (!gs.length) bad("no Google mailbox connected (npm run connect:google <code>)");
  for (const c of gs) {
    try {
      const me = await google.whoAmI(c.id);
      const cals = await google.listCalendars(c.id);
      const lists = await google.listTaskLists(c.id);
      ok(`${me.emailAddress}: ${me.messagesTotal} emails, ${cals.length} calendars, ${lists.length} task lists`);
    } catch (e) {
      bad(`${c.label}: ${(e as Error).message}`);
    }
  }

  console.log("\nXero");
  if (!xero.isTokenOwner()) console.log("  --   held by production (checked there)");
  else try {
    const tenants = await xero.syncTenants();
    for (const t of tenants) {
      try {
        const org = await xero.organisation(t.tenantId);
        const due = await xero.invoices(t.tenantId, { status: "AUTHORISED", type: "ACCPAY" });
        ok(`${org.Name} (${org.BaseCurrency}): ${due.length} bills awaiting payment`);
      } catch (e) {
        bad(`${t.tenantName}: ${(e as Error).message}`);
      }
    }
  } catch (e) {
    bad(`Xero: ${(e as Error).message}`);
  }

  console.log("\nHH Data Management");
  try {
    const accs = await hhdm.accounts();
    ok(`${accs.length} EBM accounts: ${accs.map((a) => a.name).join(", ")}`);
  } catch (e) {
    bad(`HHDM: ${(e as Error).message}`);
  }

  console.log("\nAI");
  try {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const c = new Anthropic({ apiKey: env.anthropicApiKey });
    const r = await c.messages.create({ model: env.aiModel, max_tokens: 5, messages: [{ role: "user", content: "Say OK" }] });
    ok(`${env.aiModel} responded: ${r.content.map((x) => (x.type === "text" ? x.text : "")).join("")}`);
  } catch (e) {
    bad(`AI: ${(e as Error).message}`);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
