"use client";

import { useState } from "react";
import Link from "next/link";
import { needsAction, draftAction, needsCalendarAction } from "../actions";
import type { TriageAction } from "@/db/schema";

export type NeedItem = {
  id: string;
  priority: "P1" | "P2";
  status: "open" | "done" | "dismissed" | "replied";
  why: string;
  from: string;
  subject: string;
  when: string;
  due: string | null;
  hasDue: boolean;
  actions: TriageAction[];
  teamReplied: string[];
  link: string;
  draft: string | null;
};
type Draft = { body: string; to: string; subject: string; compose: string; emailLink: string; forWho: string | null };

const DOT = { P1: "bg-red-600", P2: "bg-amber-400" };

export default function Needs({ items }: { items: NeedItem[] }) {
  const [sel, setSel] = useState<NeedItem | null>(null);
  const open = items.filter((i) => i.status === "open");
  const p1 = open.filter((i) => i.priority === "P1");
  const p2 = open.filter((i) => i.priority === "P2");
  const closed = items.filter((i) => i.status !== "open");

  return (
    <>
      {open.length === 0 && <p className="text-neutral-500 py-10 text-center">Nothing needs you right now.</p>}
      {p1.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold mb-2">Decide today <span className="text-neutral-500 font-normal">{p1.length}</span></h2>
          <List list={p1} onPick={setSel} />
        </section>
      )}
      {p2.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold mb-2">This week <span className="text-neutral-500 font-normal">{p2.length}</span></h2>
          <List list={p2} onPick={setSel} />
        </section>
      )}
      {closed.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Dealt with</h2>
          <List list={closed} onPick={setSel} />
        </section>
      )}
      {sel && <Sheet item={sel} onClose={() => setSel(null)} />}
    </>
  );
}

function List({ list, onPick }: { list: NeedItem[]; onPick: (i: NeedItem) => void }) {
  return (
    <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
      {list.map((i) => (
        <li key={i.id}>
          <button onClick={() => onPick(i)} className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-neutral-50">
            <span className={`h-3 w-3 rounded-full shrink-0 ${i.status === "open" ? DOT[i.priority] : "bg-neutral-300"}`} />
            <div className="min-w-0 flex-1">
              <div className={`font-medium truncate ${i.status === "open" ? "" : "text-neutral-500"}`}>{i.why}</div>
              <div className="text-[15px] text-neutral-500 truncate">
                {i.from} · {i.when}
                {i.due && i.status === "open" ? <span className="text-red-700"> · by {i.due}</span> : null}
                {i.teamReplied.length ? <span className="text-green-700"> · {i.teamReplied.join(", ")} replied</span> : null}
                {i.status === "replied" ? " · you answered" : i.status === "done" ? " · done" : i.status === "dismissed" ? " · not important" : ""}
              </div>
            </div>
            <span className="text-neutral-300 text-xl">›</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Sheet({ item, onClose }: { item: NeedItem; onClose: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [intent, setIntent] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const go = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message || "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const makeDraft = (forWho: string | null) =>
    go(forWho ? `d:${forWho}` : "reply", async () => {
      const d = await draftAction(item.id, forWho, intent.trim() || null);
      setDraft({ ...d, forWho });
    });
  const close = (status: "done" | "dismissed" | "open") => go(status, async () => { await needsAction(item.id, status); onClose(); });

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-6" onClick={onClose}>
      <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-5 md:p-6 shadow-xl space-y-4" onClick={(e) => e.stopPropagation()}>
        <div>
          <div className={`text-sm font-semibold uppercase tracking-wide ${item.priority === "P1" ? "text-red-600" : "text-amber-600"}`}>
            {item.priority === "P1" ? "Decide today" : "This week"}
            {item.due ? ` · by ${item.due}` : ""}
          </div>
          <h2 className="text-2xl font-bold leading-tight">{item.why}</h2>
          <p className="text-neutral-600 mt-1">
            From {item.from}, {item.when}. “{item.subject}”
          </p>
          {item.teamReplied.length > 0 && <p className="text-green-700 mt-1">{item.teamReplied.join(", ")} already replied in this email.</p>}
        </div>

        {item.status === "open" && !draft && (
          <div className="rounded-lg bg-neutral-50 px-4 py-3 space-y-3">
            <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide">What you could do</div>
            <input value={intent} onChange={(e) => setIntent(e.target.value)} placeholder="What do you want to say? (optional, e.g. yes, but only 2 cars)" className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-[16px] bg-white" />
            <div className="flex flex-wrap gap-2">
              {item.actions.map((a, i) => {
                const cls = `rounded-lg px-4 py-2 font-semibold disabled:opacity-40 ${i === 0 ? "bg-orange-500 text-white" : "border border-neutral-300 bg-white"}`;
                if (a.kind === "reply") return <button key={i} disabled={!!busy} onClick={() => makeDraft(null)} className={cls}>{busy === "reply" ? "Writing…" : a.label}</button>;
                if (a.kind === "delegate" && a.who) return <button key={i} disabled={!!busy} onClick={() => makeDraft(a.who)} className={cls}>{busy === `d:${a.who}` ? "Writing…" : a.label}</button>;
                if (a.kind === "calendar" && item.hasDue) return <button key={i} disabled={!!busy} onClick={() => go("cal", async () => { const d = await needsCalendarAction(item.id); setNote(`Added to your calendar on ${d}.`); })} className={cls}>{a.label}</button>;
                if (a.kind === "pay") return <Link key={i} href="/money" className={cls}>{a.label}</Link>;
                if (a.kind === "read") return <a key={i} href={item.link} target="_blank" className={cls}>{a.label}</a>;
                return null;
              })}
              {!item.actions.some((a) => a.kind === "reply") && <button disabled={!!busy} onClick={() => makeDraft(null)} className="rounded-lg px-4 py-2 font-semibold border border-neutral-300 bg-white disabled:opacity-40">{busy === "reply" ? "Writing…" : "Draft a reply"}</button>}
            </div>
            {note && <p className="text-green-700">{note}</p>}
          </div>
        )}

        {draft && (
          <div className="rounded-lg bg-neutral-50 px-4 py-3 space-y-3">
            <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide">{draft.forWho ? `Note to ${draft.forWho}` : "Your reply"} · edit as you like</div>
            <textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={Math.min(14, draft.body.split("\n").length + 2)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-[16px] bg-white" />
            <p className="text-neutral-500 text-[15px]">Anything in [brackets] is for you to fill in. EBM OS never sends it for you.</p>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => navigator.clipboard.writeText(draft.body).then(() => setNote("Copied."))} className="rounded-lg bg-orange-500 text-white px-4 py-2 font-semibold">Copy</button>
              {draft.forWho ? (
                <a href={draft.compose.replace(/body=[^&]*/, `body=${encodeURIComponent(draft.body)}`)} target="_blank" className="rounded-lg border border-neutral-300 bg-white px-4 py-2 font-semibold">Open in Gmail to {draft.forWho}</a>
              ) : (
                <a href={item.link} target="_blank" className="rounded-lg border border-neutral-300 bg-white px-4 py-2 font-semibold">Open the email to reply</a>
              )}
              <button onClick={() => setDraft(null)} className="rounded-lg px-4 py-2 font-semibold text-neutral-500">Back</button>
            </div>
            {draft.forWho && <p className="text-neutral-500 text-[15px]">Once you send it, it shows up in Waiting on until {draft.forWho} answers.</p>}
            {note && <p className="text-green-700">{note}</p>}
          </div>
        )}

        {err && <p className="text-red-600">{err}</p>}

        <div className="flex flex-wrap gap-3 pt-1">
          <a href={item.link} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open email</a>
          {item.status === "open" ? (
            <>
              <button disabled={!!busy} onClick={() => close("done")} className="rounded-lg border border-neutral-300 px-5 py-3 font-semibold disabled:opacity-40">Done</button>
              <button disabled={!!busy} onClick={() => close("dismissed")} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Not important</button>
            </>
          ) : (
            <button disabled={!!busy} onClick={() => close("open")} className="rounded-lg border border-neutral-300 px-5 py-3 font-semibold disabled:opacity-40">Put back on the list</button>
          )}
          <button onClick={onClose} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
        </div>
      </div>
    </div>
  );
}
