// Store credentials in the encrypted vault.
//   npm run connect:google -- --refresh <refresh_token>        (token you already have)
//   npm run connect:google -- --code <code>                    (fresh code from the localhost URL)
//   npm run connect:xero   -- --refresh <refresh_token>
//   npm run connect:xero   -- --code <code>
//   npm run connect:hhdm                                       (uses HHDM_API_KEY from .env)
import "dotenv/config";
import { saveConnection, markOk } from "@/connectors/vault";
import * as google from "@/connectors/google";
import * as xero from "@/connectors/xero";
import * as hhdm from "@/connectors/hhdm";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const which = process.argv[2];
  if (which === "google") {
    let refresh = arg("refresh");
    if (!refresh) {
      const code = arg("code");
      if (!code) throw new Error("need --refresh <token> or --code <code>");
      refresh = (await google.connectWithCode(decodeURIComponent(code))).refresh_token;
    }
    const tmpId = `google:pending-${Date.now()}`;
    await saveConnection({ id: tmpId, provider: "google", label: "pending", secret: { refresh_token: refresh } });
    const me = await google.whoAmI(tmpId);
    const id = `google:${me.emailAddress.toLowerCase()}`;
    await saveConnection({ id, provider: "google", label: me.emailAddress, secret: { refresh_token: refresh } });
    await markOk(id);
    const { getDb, schema } = await import("@/db");
    const { eq } = await import("drizzle-orm");
    await (await getDb()).delete(schema.connections).where(eq(schema.connections.id, tmpId));
    console.log(`Connected Google: ${me.emailAddress}`);
  } else if (which === "xero") {
    const refresh = arg("refresh");
    if (refresh) {
      await saveConnection({ id: "xero:auth", provider: "xero", label: "Xero login", secret: { refresh_token: refresh } });
      const tenants = await xero.syncTenants();
      console.log(`Connected Xero: ${tenants.map((t) => t.tenantName).join(", ")}`);
    } else {
      const code = arg("code");
      if (!code) throw new Error("need --refresh <token> or --code <code>");
      const tenants = await xero.connectWithCode(code);
      console.log(`Connected Xero: ${tenants.map((t) => t.tenantName).join(", ")}`);
    }
  } else if (which === "hhdm") {
    const accs = await hhdm.accounts();
    await saveConnection({ id: "hhdm", provider: "hhdm", label: "HH Data Management", secret: { via: "env" }, meta: { accounts: accs.map((a) => a.name) } });
    await markOk("hhdm");
    console.log(`Connected HHDM: ${accs.map((a) => a.name).join(", ")}`);
  } else {
    throw new Error("usage: connect <google|xero|hhdm>");
  }
  process.exit(0);
}
main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
