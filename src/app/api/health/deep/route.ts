import { checkHealth } from "@/jobs/watchdog";

export const dynamic = "force-dynamic";

// For the outside monitor. 200 when everything works, 503 with the list of problems when not.
// Contains no email content, names or secrets.
export async function GET(req: Request) {
  const key = process.env.HEALTH_KEY;
  if (key && new URL(req.url).searchParams.get("key") !== key) return new Response("not found", { status: 404 });
  try {
    const h = await checkHealth();
    const mask = (p: string) => p.replace(/\S+@\S+/g, "(mailbox)");
    // 503 only when email is not being read or alerts can't be sent; smaller problems are emailed by the watchdog.
    return Response.json({ ok: h.ok, critical: h.critical.map(mask), problems: h.problems.map(mask), lastScanMinutesAgo: h.lastScanMinutesAgo }, { status: h.critical.length ? 503 : 200 });
  } catch (e) {
    return Response.json({ ok: false, problems: [`health check crashed: ${(e as Error).message.slice(0, 120)}`] }, { status: 503 });
  }
}
