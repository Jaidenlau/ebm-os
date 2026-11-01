import { unzipSync, strFromU8 } from "fflate";
import { simpleParser } from "mailparser";
import { pdfText } from "./pdf";
import { looksGarbled, transcribe } from "./transcribe";
import { htmlToText } from "@/connectors/google";
import { isAiServiceError } from "./ai-errors";

// Turns any attachment into text the extractor can read, or explains why it couldn't.
// Nothing is dropped silently: every unreadable document produces a note that reaches the brief.

export type DocText = { name: string; text: string; transcribed?: boolean };
export type DocResult = { docs: DocText[]; notes: string[] };

const MAX_PDF = 30_000_000;
const MAX_IMAGE = 4_500_000;
const MIN_IMAGE = 60_000; // smaller images are signatures and logos

function ext(name: string) {
  return (name.split(".").pop() ?? "").toLowerCase();
}

export function kindOf(name: string, mime: string): string {
  const e = ext(name);
  if (e === "pdf" || mime === "application/pdf") return "pdf";
  if (["png", "jpg", "jpeg", "webp"].includes(e) || /^image\/(png|jpe?g|webp)$/.test(mime)) return "image";
  if (e === "gif" || mime === "image/gif") return "gif";
  if (e === "xlsx" || e === "xlsm") return "xlsx";
  if (e === "docx") return "docx";
  if (e === "pptx") return "pptx";
  if (e === "pkpass") return "pkpass";
  if (e === "ics" || mime === "text/calendar" || mime === "application/ics") return "text";
  if (["csv", "txt", "tsv"].includes(e) || mime === "text/plain" || mime === "text/csv") return "text";
  if (e === "eml" || mime === "message/rfc822") return "eml";
  if (["xls", "doc", "ppt", "pages", "numbers", "key", "odt", "ods", "rtf"].includes(e)) return "office-old";
  if (["html", "htm"].includes(e) || mime === "text/html") return "html";
  if (e === "xml" || mime === "application/xml" || mime === "text/xml") return "xml";
  if (e === "p7m" || mime === "application/pkcs7-mime") return "p7m"; // signed e-invoice (Italy's FatturaPA)
  if (["heic", "heif", "tif", "tiff", "bmp"].includes(e) || /^image\/(heic|heif|tiff|bmp)$/.test(mime)) return "image-unsupported";
  if (e === "msg" || mime === "application/vnd.ms-outlook") return "outlook-msg";
  if (["zip", "rar", "7z"].includes(e) || /zip|x-rar|x-7z/.test(mime)) return "archive";
  return "other";
}

function xmlText(xml: string, tag: RegExp, para: RegExp): string {
  return xml
    .replace(para, "\n")
    .replace(tag, (_m, t) => t)
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function xlsxText(buf: Buffer): string {
  const z = unzipSync(new Uint8Array(buf));
  const shared: string[] = [];
  const ss = z["xl/sharedStrings.xml"];
  if (ss) for (const m of strFromU8(ss).matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
  const out: string[] = [];
  for (const f of Object.keys(z).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort()) {
    out.push(`--- ${f.replace("xl/worksheets/", "").replace(".xml", "")} ---`);
    for (const row of strFromU8(z[f]).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const c of row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
        const isShared = /t="s"/.test(c[1]);
        const inline = c[2].match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
        const v = c[2].match(/<v>([\s\S]*?)<\/v>/)?.[1];
        cells.push(inline ? inline[1] : isShared && v != null ? shared[Number(v)] ?? "" : v ?? "");
      }
      if (cells.some((x) => x.trim())) out.push(cells.join(" | "));
    }
  }
  return out.join("\n").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function docxText(buf: Buffer): string {
  const z = unzipSync(new Uint8Array(buf));
  const doc = z["word/document.xml"];
  if (!doc) return "";
  return xmlText(strFromU8(doc).replace(/<w:tab\/>/g, " | "), /<w:t[^>]*>([\s\S]*?)<\/w:t>/g, /<\/w:p>/g);
}

function pptxText(buf: Buffer): string {
  const z = unzipSync(new Uint8Array(buf));
  return Object.keys(z)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
    .map((f, i) => `--- slide ${i + 1} ---\n` + xmlText(strFromU8(z[f]), /<a:t>([\s\S]*?)<\/a:t>/g, /<\/a:p>/g))
    .join("\n\n");
}

function pkpassText(buf: Buffer): string {
  const z = unzipSync(new Uint8Array(buf));
  const p = z["pass.json"];
  return p ? strFromU8(p) : "";
}

// The real image type from the file's first bytes (a .jpg sent as octet-stream, or "image/jpg").
export function sniffImage(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

// depth guards against emails nested inside emails inside emails
export async function readAttachment(buf: Buffer, name: string, mime: string, depth = 0): Promise<DocResult> {
  const kind = kindOf(name, mime);
  try {
    switch (kind) {
      case "pdf": {
        if (buf.length > MAX_PDF) return { docs: [], notes: [`${name}: PDF too large to read (${Math.round(buf.length / 1e6)} MB)`] };
        const { text } = await pdfText(buf);
        if (!looksGarbled(text)) return { docs: [{ name, text }], notes: [] };
        const t = await transcribe(buf, name, "pdf");
        return t ? { docs: [{ name, text: t, transcribed: true }], notes: [] } : { docs: [], notes: [`${name}: PDF has no readable text`] };
      }
      case "image": {
        if (buf.length < MIN_IMAGE) return { docs: [], notes: [] }; // logo or signature
        if (buf.length > MAX_IMAGE) return { docs: [], notes: [`${name}: image too large to read`] };
        const t = await transcribe(buf, name, "image", sniffImage(buf) ?? mime);
        return t ? { docs: [{ name, text: t, transcribed: true }], notes: [] } : { docs: [], notes: [] };
      }
      case "gif":
        return { docs: [], notes: [] };
      case "xlsx":
        return { docs: [{ name, text: xlsxText(buf) }], notes: [] };
      case "docx":
        return { docs: [{ name, text: docxText(buf) }], notes: [] };
      case "pptx":
        return { docs: [{ name, text: pptxText(buf) }], notes: [] };
      case "pkpass":
        return { docs: [{ name, text: pkpassText(buf) }], notes: [] };
      case "text":
        return { docs: [{ name, text: buf.toString("utf8") }], notes: [] };
      case "eml": {
        if (depth > 2) return { docs: [], notes: [`${name}: forwarded email nested too deep`] };
        const mail = await simpleParser(buf);
        const body = (mail.text ?? (mail.html ? htmlToText(String(mail.html)) : "")).trim();
        const head = `From: ${mail.from?.text ?? ""}\nTo: ${Array.isArray(mail.to) ? mail.to.map((t) => t.text).join(", ") : mail.to?.text ?? ""}\nDate: ${mail.date?.toISOString() ?? ""}\nSubject: ${mail.subject ?? ""}`;
        const res: DocResult = { docs: [{ name, text: `${head}\n\n${body}` }], notes: [] };
        for (const a of mail.attachments ?? []) {
          const inner = await readAttachment(a.content, `${name} > ${a.filename ?? "attachment"}`, a.contentType ?? "", depth + 1);
          res.docs.push(...inner.docs);
          res.notes.push(...inner.notes);
        }
        return res;
      }
      case "office-old":
        return { docs: [], notes: [`${name}: old Office format, open it manually`] };
      case "html":
        return { docs: [{ name, text: htmlToText(buf.toString("utf8")) }], notes: [] };
      case "xml":
        return { docs: [{ name, text: buf.toString("utf8") }], notes: [] };
      case "p7m": {
        // The signed file wraps a readable XML invoice: take the XML out of the envelope.
        const raw = buf.toString("latin1");
        const start = raw.indexOf("<?xml");
        const endTag = raw.match(/<\/([A-Za-z0-9_:-]*FatturaElettronica)>/);
        const end = endTag ? raw.indexOf(endTag[0]) + endTag[0].length : -1;
        if (start >= 0 && end > start) return { docs: [{ name, text: Buffer.from(raw.slice(start, end), "latin1").toString("utf8") }], notes: [] };
        return { docs: [], notes: [`${name}: signed document I couldn't open, open it manually`] };
      }
      case "image-unsupported":
        return buf.length < MIN_IMAGE ? { docs: [], notes: [] } : { docs: [], notes: [`${name}: photo format I can't read, open it manually`] };
      case "outlook-msg":
        return { docs: [], notes: [`${name}: attached Outlook email, open it manually`] };
      case "archive":
        return { docs: [], notes: [`${name}: zipped attachment, open it manually`] };
      default:
        return { docs: [], notes: [] }; // videos, zips, etc.
    }
  } catch (e) {
    // The AI being down is not the document's fault: the whole email waits and is read again later.
    if (isAiServiceError(e)) throw e;
    return { docs: [], notes: [`${name}: could not be read (${(e as Error).message.slice(0, 80)})`] };
  }
}
