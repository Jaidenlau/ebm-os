import { cookies } from "next/headers";
import { verify } from "@/lib/crypto";
import { ask } from "@/jobs/ask";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const c = await cookies();
  if (verify(c.get("ebm_session")?.value) !== "earl") return Response.json({ error: "not signed in" }, { status: 401 });
  const body = (await req.json()) as { question?: string; history?: { role: "user" | "assistant"; content: string }[] };
  const q = (body.question ?? "").trim().slice(0, 1000);
  if (!q) return Response.json({ error: "ask something" }, { status: 400 });
  try {
    return Response.json({ answer: await ask(q, body.history ?? []) });
  } catch (e) {
    const msg = (e as Error).message;
    const friendly = /credit balance/i.test(msg) ? "The AI service is out of credit. Jaiden has been told." : "Couldn't answer just now. Try again in a minute.";
    console.error("[ask]", msg.slice(0, 200));
    return Response.json({ error: friendly }, { status: 500 });
  }
}
