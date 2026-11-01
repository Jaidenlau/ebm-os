import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env";

// Some PDFs have broken fonts, so text extraction returns symbols. For those we let
// the AI read the PDF visually and give us a faithful plain-text transcript, which
// the normal extraction (with its quote check) then runs on.

export function looksGarbled(text: string): boolean {
  const body = text.replace(/--- page \d+ ---/g, "").trim();
  if (body.length < 20) return true;
  const good = (body.match(/[A-Za-z0-9 \n\t.,:;()\-\/]/g) ?? []).length;
  return good / body.length < 0.8;
}

export async function transcribePdf(buf: Buffer, name: string): Promise<string> {
  const client = new Anthropic({ apiKey: env.anthropicApiKey });
  const res = await client.messages.stream({
    model: env.aiModel,
    max_tokens: 16000,
    messages: [
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") } },
          {
            type: "text",
            text: `Transcribe this document (${name}) to plain text, exactly as written. Keep every date, time, name and table row. For tables, write one row per line with cells separated by " | ". Mark each page with "--- page N ---". Do not summarise, interpret or add anything.`,
          },
        ],
      },
    ],
  }).finalMessage();
  return res.content.map((c) => (c.type === "text" ? c.text : "")).join("").trim();
}
