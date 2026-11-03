"use client";

import { useState } from "react";
import { lc, type PartState } from "@/lib/fleet";
import { chaseAction, renewalOwnerAction } from "../actions";

export type CarRow = {
  tab: string;
  what: string;
  fin: string;
  startNo: string;
  lastEdit: string | null;
  state: PartState;
  line: string;
  parts: { name: string; when: string | null; state: PartState; text: string; info: boolean; follow: string | null }[];
};
export type Timeline = { month: string; rows: { car: string; part: string; date: string; days: number; state: PartState; follow: string | null }[] }[];
export type View = {
  sheetName: string;
  sheetUrl: string;
  changed: string;
  tiles: { cantRace: number; in30: number; in90: number; missing: number };
  owner: { email: string; name: string; phone: string | null };
  staff: { name: string; email: string }[];
  chase: { ids: string[]; text: string; whatsapp: string; email: string } | null;
  gaps: string[];
  gapsChase: { whatsapp: string; text: string } | null;
  renewed: string[];
};

const DOT: Record<PartState, string> = { expired: "bg-red-600", due30: "bg-amber-500", due60: "bg-amber-300", due90: "bg-neutral-300", missing: "bg-neutral-300", ok: "bg-green-500", na: "bg-neutral-200" };
const TEXT: Record<PartState, string> = { expired: "text-red-700", due30: "text-amber-700", due60: "text-amber-700", due90: "text-neutral-500", missing: "text-neutral-500", ok: "text-neutral-500", na: "text-neutral-400" };

export default function Expiry({ view, cars, timeline }: { view: View; cars: CarRow[]; timeline: Timeline }) {
  const [sel, setSel] = useState<CarRow | null>(null);
  const [showMsg, setShowMsg] = useState(false);
  const [owner, setOwner] = useState(view.owner.email);
  const cant = cars.filter((c) => c.state === "expired");
  const t = view.tiles;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Expiry</h1>
        <p className="text-neutral-500 mt-1">
          Every safety part with an expiry date, from “{view.sheetName}” ({view.changed}). An expired part means the car can&apos;t race.
        </p>
      </div>

      {/* At a glance */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Tile n={t.cantRace} label={t.cantRace === 1 ? "car can't race" : "cars can't race"} tone={t.cantRace ? "red" : "ok"} />
        <Tile n={t.in30} label="parts expire in 30 days" tone={t.in30 ? "amber" : "ok"} />
        <Tile n={t.in90} label="parts expire in 90 days" tone="plain" />
        <Tile n={t.missing} label="dates missing in the sheet" tone="plain" />
      </div>

      {/* Who renews, and one tap to chase */}
      <section className="rounded-xl bg-white border border-neutral-200 px-4 py-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">Renewals are handled by</span>
          <select
            value={owner}
            onChange={async (e) => { setOwner(e.target.value); await renewalOwnerAction(e.target.value); }}
            className="rounded-lg border border-neutral-300 px-3 py-1.5 bg-white font-semibold"
          >
            {view.staff.map((s) => <option key={s.email} value={s.email}>{s.name}</option>)}
          </select>
          <span className="text-neutral-500 text-[15px]">Every expired or soon-expiring part is a task for them in Team tasks. It closes by itself when the sheet shows the new date.</span>
        </div>
        {view.chase && (
          <div className="flex flex-wrap items-center gap-2">
            <a href={view.chase.whatsapp} target="_blank" onClick={() => { chaseAction(view.chase!.ids).catch(() => {}); }} className="rounded-lg bg-green-600 text-white px-4 py-2 font-semibold">Send {view.owner.name} everything to renew on WhatsApp</a>
            <a href={view.chase.email} target="_blank" onClick={() => { chaseAction(view.chase!.ids).catch(() => {}); }} className="rounded-lg border border-neutral-300 px-3 py-2 font-semibold">Email</a>
            <button onClick={() => setShowMsg((v) => !v)} className="text-neutral-500 px-1">{showMsg ? "Hide message" : "See message"}</button>
            {showMsg && <pre className="basis-full whitespace-pre-wrap font-sans text-[15px] text-neutral-700 bg-neutral-50 rounded-lg px-4 py-3">{view.chase.text}</pre>}
          </div>
        )}
        {view.renewed.length > 0 && <div className="text-green-700 text-[15px]">Renewed recently: {view.renewed.join("; ")}</div>}
      </section>

      {/* Can't race */}
      {cant.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold mb-2 text-red-700">Can&apos;t race right now</h2>
          <div className="grid md:grid-cols-2 gap-3">
            {cant.map((c) => (
              <button key={c.tab} onClick={() => setSel(c)} className="text-left rounded-xl bg-white border border-red-200 px-4 py-3 hover:border-red-400">
                <div className="font-semibold">{c.tab} <span className="text-neutral-400 font-normal">· {c.what}</span></div>
                <ul className="mt-1.5 space-y-1">
                  {c.parts.filter((p) => p.state === "expired").map((p) => (
                    <li key={p.name} className="text-[15px]">
                      <span className="text-red-700 font-medium">{p.name}</span> <span className="text-red-700">{p.text}</span>
                      {p.follow && <div className="text-neutral-500 text-[14px]">{p.follow}</div>}
                    </li>
                  ))}
                </ul>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Timeline */}
      <section>
        <h2 className="text-lg font-semibold mb-2">Coming up in the next 12 months</h2>
        {timeline.length === 0 && <p className="text-neutral-500">Nothing expires in the next 12 months.</p>}
        <div className="space-y-4">
          {timeline.map((m) => (
            <div key={m.month}>
              <div className="text-sm font-semibold uppercase tracking-wide text-neutral-500 mb-1.5">{m.month}</div>
              <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
                {m.rows.map((r) => (
                  <li key={`${r.car}-${r.part}-${r.date}`} className="flex items-center gap-3 px-4 py-2.5">
                    <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[r.state]}`} />
                    <span className="w-28 shrink-0 text-[15px] text-neutral-600">{r.date}</span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{r.car}: {lc(r.part)}</div>
                      {r.follow && <div className="text-[14px] text-neutral-500 truncate">{r.follow}</div>}
                    </div>
                    <span className={`text-[15px] shrink-0 ${TEXT[r.state]}`}>{r.days === 0 ? "today" : `in ${r.days} days`}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* All cars */}
      <section>
        <h2 className="text-lg font-semibold mb-2">All cars</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {cars.map((c) => (
            <button key={c.tab} onClick={() => setSel(c)} className="text-left rounded-xl bg-white border border-neutral-200 px-4 py-3 hover:border-neutral-400">
              <div className="flex items-center gap-2">
                <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[c.state]}`} />
                <span className="font-semibold truncate">{c.tab}</span>
              </div>
              <div className="text-neutral-400 text-[14px] truncate">{c.what || "no details yet"}</div>
              <div className={`text-[14px] mt-1 line-clamp-2 ${TEXT[c.state]}`}>{c.line}</div>
            </button>
          ))}
        </div>
      </section>

      {/* Gaps */}
      {view.gaps.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Gaps in the sheet</h2>
          <div className="rounded-xl bg-white border border-neutral-200 px-4 py-3 space-y-1.5 text-[15px] text-neutral-700">
            {view.gaps.map((p) => <div key={p}>{p}</div>)}
            {view.gapsChase && (
              <div className="pt-2">
                <a href={view.gapsChase.whatsapp} target="_blank" className="inline-block rounded-lg border border-green-600 text-green-700 px-4 py-2 font-semibold">Ask {view.owner.name} to fill these on WhatsApp</a>
              </div>
            )}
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
                <li key={p.name} className="flex items-start gap-3 px-3 py-2.5">
                  <span className={`h-2.5 w-2.5 mt-2 rounded-full shrink-0 ${DOT[p.state]}`} />
                  <div className="flex-1">
                    <div className="font-medium">{p.name}</div>
                    {p.follow && <div className="text-[14px] text-neutral-500">{p.follow}</div>}
                  </div>
                  <div className={`text-[15px] text-right ${TEXT[p.state]}`}>{p.text}</div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-3 pt-1">
              <a href={view.sheetUrl} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open the sheet</a>
              <button onClick={() => setSel(null)} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Tile({ n, label, tone }: { n: number; label: string; tone: "red" | "amber" | "ok" | "plain" }) {
  const cls = tone === "red" ? "border-red-300 bg-red-50 text-red-700" : tone === "amber" ? "border-amber-300 bg-amber-50 text-amber-800" : tone === "ok" ? "border-green-200 bg-green-50 text-green-800" : "border-neutral-200 bg-white text-neutral-800";
  return (
    <div className={`rounded-xl border px-4 py-3 ${cls}`}>
      <div className="text-3xl font-bold leading-none">{n}</div>
      <div className="text-[15px] mt-1">{label}</div>
    </div>
  );
}
