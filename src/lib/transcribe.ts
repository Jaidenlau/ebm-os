import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env";
import { recordUsage } from "./ai-usage";

// Some documents have no usable text layer (broken fonts, scans, photos of invoices).
// For those the AI reads the page visually and writes a faithful transcript, which then goes
// through the same extraction and quote checks as any other text.

export function looksGarbled(text: string): boolean {
  const body = text.replace(/--- page \d+ ---/g, "").trim();
  if (body.length < 20) return true;
  // Real documents are mostly letters and digits; broken font maps come out as runs of symbols.
  const nonSpace = body.replace(/\s/g, "");
  const alnum = (nonSpace.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return alnum / nonSpace.length < 0.55;
}

const PROMPT = (name: string) =>
  `Transcribe this document (${name}) to plain text, exactly as written. Keep every date, time, name, amount, reference number and table row. For tables, write one row per line with cells separated by " | ". Mark each page with "--- page N ---". Do not summarise, interpret, correct or add anything. If it contains no readable text, reply with exactly: NO TEXT`;

export async function transcribe(buf: Buffer, name: string, kind: "pdf" | "image", mime = "image/png", model = env.transcribeModel): Promise<string> {
  const client = new Anthropic({ apiKey: env.anthropicApiKey, maxRetries: 4 });
  const block =
    kind === "pdf"
      ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") } } as const)
      : ({
          type: "image",
          source: { type: "base64", media_type: (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime) ? mime : "image/png") as "image/png", data: buf.toString("base64") },
        } as const);
  const res = await client.messages
    .stream({ model, max_tokens: 16000, messages: [{ role: "user", content: [block, { type: "text", text: PROMPT(name) }] }] })
    .finalMessage();
  recordUsage(`${model} transcribe`, res.usage);
  const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("").trim();
  return text === "NO TEXT" ? "" : text;
}

// Back-compat
export const transcribePdf = (buf: Buffer, name: string) => transcribe(buf, name, "pdf");
