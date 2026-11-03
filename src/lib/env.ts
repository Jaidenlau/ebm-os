// Central place for configuration. Everything comes from .env (local) or
// Railway variables (production). Nothing secret is hard-coded.

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

export const env = {
  // Where the data lives. Postgres URL on Railway; empty means local PGlite file.
  databaseUrl: process.env.DATABASE_URL ?? "",
  localDataDir: process.env.LOCAL_DATA_DIR ?? "./data",

  // 32-byte key (base64) used to encrypt stored tokens.
  get vaultKey() {
    return req("VAULT_KEY");
  },

  // Dashboard login.
  get appPassword() {
    return req("APP_PASSWORD");
  },
  get sessionSecret() {
    return req("SESSION_SECRET");
  },

  // Google OAuth app (Autoploy's desktop client).
  get googleClientId() {
    return req("GOOGLE_CLIENT_ID");
  },
  get googleClientSecret() {
    return req("GOOGLE_CLIENT_SECRET");
  },

  // Xero OAuth app.
  get xeroClientId() {
    return req("XERO_CLIENT_ID");
  },
  get xeroClientSecret() {
    return req("XERO_CLIENT_SECRET");
  },

  // HH Data Management.
  hhdmBaseUrl: process.env.HHDM_BASE_URL ?? "https://hhdm-api.hh-dev.com",
  get hhdmApiKey() {
    return req("HHDM_API_KEY");
  },

  // AI.
  get anthropicApiKey() {
    return req("ANTHROPIC_API_KEY");
  },
  aiModel: process.env.AI_MODEL ?? "claude-sonnet-5-5",
  // Timetables and itineraries (many times in one document) go to the stronger model: in a side-by-side
  // test on his real email the cheap model missed about 1 in 10 timetable rows; bills came out the same.
  aiModelDense: process.env.AI_MODEL_DENSE ?? "claude-sonnet-5-5",
  // Reads scanned PDFs and photos; defaults to the main model.
  get transcribeModel() {
    return process.env.TRANSCRIBE_MODEL ?? this.aiModel;
  },

  // Where Earl is right now (worked out from his flights, see jobs/location.ts); his base until known.
  // Everything he sees (calendar, "today", the 7am brief) follows it.
  get timezone(): string {
    return (globalThis as { __ebmZone?: string }).__ebmZone ?? this.homeZone;
  },
  // His base. Used where a fixed zone is safer (reading dates out of emails).
  homeZone: process.env.EBM_TIMEZONE ?? "Asia/Singapore",
  principal: process.env.EBM_PRINCIPAL ?? "Earl Bamber",
};
