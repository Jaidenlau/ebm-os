"use client";

import { useState } from "react";
import type { PartState } from "@/lib/fleet";

export type CarRow = {
  tab: string;
  what: string;
  fin: string;
  startNo: string;
  lastEdit: string | null;
  state: PartState;
  line: string;
  parts: { name: string; when: string | null; state: PartState; text: string; info: boolean }[];
};

const DOT: Record<PartState, string> = { expired: "bg-red-600", due30: "bg-amber-500", due60: "bg-amber-300", due90: "bg-neutral-200", missing: "bg-neutral-300", ok: "bg-green-500", na: "bg-neutral-200" };
const TEXT: Record<PartState, string> = { expired: "text-red-700", due30: "text-amber-700", due60: "text-amber-700", due90: "text-neutral-500", missing: "text-neutral-500", ok: "text-neutral-500", na: "text-neutral-400" };

export default function Fleet({ rows, problems, sheetUrl }: { rows: CarRow[]; problems: string[]; sheetUrl: string }) {
  const [sel, setSel] = useState<CarRow | null>(null);
  return (
    <>
      <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
        {rows.map((r) => (
          <li key={r.tab}>
            <button onClick={() => setSel(r)} className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-neutral-50">
              <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[r.state]}`} />
              <div className="min-w-0 flex-1">
                <div className="font-medium truncate">
                  {r.tab} <span className="text-neutral-400 font-normal">· {r.what || "no details yet"}</span>
                </div>
                <div className={`text-[15px] truncate ${TEXT[r.state]}`}>{r.line}</div>
              </div>
              <span className="text-neutral-300 text-xl">›</span>
            </button>
          </li>
        ))}
      </ul>

      {problems.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Gaps in the sheet</h2>
          <div className="rounded-xl bg-white border border-neutral-200 px-4 py-3 space-y-1.5 text-[15px] text-neutral-700">
            {problems.map((p) => <div key={p}>{p}</div>)}
            <div className="text-neutral-500 pt-1">Whoever keeps the sheet can fill these in; EBM OS picks up changes within 3 hours.</div>
          </div>
        </section>
      )}

      {sel && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-6" onClick={() => setSel(null)}>
          <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-5 md:p-6 shadow-xl space-y-4" onClick={(e) => e.stopPropagation()}>
            <div>
              <div className={`text-sm font-semibold uppercase tracking-wide ${sel.state === "expired" ? "text-red-600" : sel.state.startsWith("due") ? "text-amber-600" : "text-neutral-500"}`}>
                {sel.state === "expired" ? "Can't race until fixed" : sel.state === "due30" || sel.state === "due60" ? "Parts expiring soon" : sel.state === "missing" ? "Dates missing" : "In date"}
              </div>
              <h2 className="text-2xl font-bold">{sel.tab}</h2>
              <p className="text-neutral-600">{[sel.what, sel.startNo && sel.startNo !== "#" ? `start no. ${sel.startNo}` : "", sel.fin ? `chassis ${sel.fin}` : ""].filter(Boolean).join(" · ")}</p>
              {sel.lastEdit && <p className="text-neutral-500 text-[15px]">This car&apos;s page was last updated {sel.lastEdit}.</p>}
            </div>
            <ul className="rounded-lg border border-neutral-200 divide-y divide-neutral-100">
              {sel.parts.map((p) => (
                <li key={p.name} className="flex items-center gap-3 px-3 py-2.5">
                  <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${DOT[p.state]}`} />
                  <div className="flex-1 font-medium">{p.name}</div>
                  <div className={`text-[15px] text-right ${TEXT[p.state]}`}>{p.text}</div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-3 pt-1">
              <a href={sheetUrl} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open the sheet</a>
              <button onClick={() => setSel(null)} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
