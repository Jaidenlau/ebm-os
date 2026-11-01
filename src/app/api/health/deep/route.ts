import { checkHealth } from "@/jobs/watchdog";

export const dynamic = "force-dynamic";

// For the outside monitor. 200 when everything works, 503 with the list of problems when not.
// Contains no email content, names or secrets.
export async function GET(req: Request) {
  const key = process.env.HEALTH_KEY;
  if (key && new URL(req.url).searchParams.get("key") !== key) return new Response("not found", { status: 404 });
  try {
    const h = await checkHealth();
    return Response.json({ ok: h.ok, problems: h.problems.map((p) => p.replace(/\S+@\S+/g, "(mailbox)")), lastScanMinutesAgo: h.lastScanMinutesAgo }, { status: h.ok ? 200 : 503 });
  } catch (e) {
    return Response.json({ ok: false, problems: [`health check crashed: ${(e as Error).message.slice(0, 120)}`] }, { status: 503 });
  }
}
