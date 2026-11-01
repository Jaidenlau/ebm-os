import { extractText, getDocumentProxy } from "unpdf";

// Text from a PDF, page by page, keeping line structure so timetables stay readable.
export async function pdfText(buf: Buffer): Promise<{ pages: number; text: string }> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = (text as string[]).map((t, i) => `--- page ${i + 1} ---\n${t.trim()}`);
  return { pages: totalPages, text: pages.join("\n\n") };
}
