// npx tsx scripts/find-event.ts <connectionId> <text>  -> lists upcoming calendar events whose title contains text
import "dotenv/config";
import { accessToken } from "@/connectors/google";
async function main() {
  const [conn, q] = process.argv.slice(2);
  const token = await accessToken(conn);
  const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
  url.searchParams.set("q", q); url.searchParams.set("timeMin", new Date().toISOString()); url.searchParams.set("singleEvents", "true");
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const j = await r.json();
  for (const e of j.items ?? []) console.log(`${e.start?.dateTime ?? e.start?.date}  ${e.summary}  ${e.htmlLink}`);
  console.log(`${(j.items ?? []).length} matching events`);
  process.exit(0);
}
main();
