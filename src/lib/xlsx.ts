import { unzipSync, strFromU8 } from "fflate";

// A small, dependency-free .xlsx reader that keeps cell positions and turns date cells into YYYY-MM-DD.
// Enough for reading Earl's register sheets; not a general spreadsheet engine.

export type Sheet = { name: string; rows: string[][] };

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");

export function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Excel serial day number -> YYYY-MM-DD (1900 date system).
export function serialToYmd(serial: number): string {
  const ms = Math.round((serial - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

export function readXlsx(buf: Uint8Array | Buffer): Sheet[] {
  const z = unzipSync(new Uint8Array(buf));
  const text = (p: string) => (z[p] ? strFromU8(z[p]) : "");
  const shared: string[] = [];
  for (const m of text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(decode([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join("")));

  // Which cell styles are dates.
  const styles = text("xl/styles.xml");
  const customDate = new Set<number>();
  for (const m of styles.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
    const code = decode(m[2]).replace(/"[^"]*"|\[[^\]]*\]/g, "");
    if (/[dy]/i.test(code) && !/^[#0.,%\s]*$/.test(code)) customDate.add(Number(m[1]));
  }
  const xfs = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  const dateStyle = [...xfs.matchAll(/<xf [^>]*?numFmtId="(\d+)"/g)].map((m) => BUILTIN_DATE.has(Number(m[1])) || customDate.has(Number(m[1])));

  const rels = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2].replace(/^\/?xl\//, "")]));
  const sheets: Sheet[] = [];
  for (const m of text("xl/workbook.xml").matchAll(/<sheet [^>]*?name="([^"]+)"[^>]*?r:id="([^"]+)"/g)) {
    const target = rels.get(m[2]);
    if (!target) continue;
    const xml = text(`xl/${target}`);
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row [^>]*?r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const c of r[2].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const ref = attrs.match(/r="([A-Z]+)\d+"/)?.[1] ?? "A";
        const t = attrs.match(/t="([^"]+)"/)?.[1];
        const s = Number(attrs.match(/s="(\d+)"/)?.[1] ?? -1);
        const body = c[2] ?? "";
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = "";
        if (t === "s" && v != null) val = shared[Number(v)] ?? "";
        else if (t === "inlineStr") val = decode([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
        else if (t === "str" || t === "e") val = decode(v ?? "");
        else if (t === "b") val = v === "1" ? "TRUE" : "FALSE";
        else if (v != null) val = s >= 0 && dateStyle[s] && Number(v) > 59 && Number(v) < 80000 ? serialToYmd(Number(v)) : v;
        row[colIndex(ref)] = val.trim();
      }
      rows[Number(r[1]) - 1] = Array.from(row, (x) => x ?? "");
    }
    sheets.push({ name: decode(m[1]), rows: Array.from(rows, (x) => x ?? []) });
  }
  return sheets;
}
