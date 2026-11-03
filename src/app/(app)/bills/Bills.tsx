"use client";

import { useState } from "react";
import { billAction, sendToHubdocAction } from "../actions";

export type BillRow = {
  id: string;
  vendor: string;
  amount: string;
  what: string;
  line: string;
  tone: "red" | "amber" | "grey" | "none";
  arrived: string;
  via: string;
  billTo: string | null;
  number: string | null;
  entity: string | null;
  entityReason: string | null;
  quote: string | null;
  link: string | null;
  dueText: string | null;
  xeroText: string;
  paid: boolean;
  checked: boolean;
  verified: boolean;
  isReceipt: boolean;
  whatToDo: string;
  howToCheck: string;
  hubdoc: { sentTo: string | null; error: string | null; canSend: boolean; entities: string[] };
};

const DOT = { red: "bg-red-600", amber: "bg-amber-400", grey: "bg-neutral-300", none: "bg-transparent" };

export type BillSection = { title: string; note?: string; rows: BillRow[]; muted?: boolean };

export default function Bills({ sections }: { sections: BillSection[] }) {
  const [sel, setSel] = useState<BillRow | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (action: "paid" | "checked" | "dismiss" | "unpaid") => {
    if (!sel) return;
    if (action === "dismiss" && !confirm("Take this off the list? Use this if it isn't yours or isn't a bill.")) return;
    setBusy(true);
    try {
      await billAction(sel.id, action);
      setSel(null);
    } finally {
      setBusy(false);
    }
  };

  const send = async (entity: string) => {
    if (!sel) return;
    setBusy(true);
    try {
      await sendToHubdocAction(sel.id, entity);
      setSel(null);
    } finally {
      setBusy(false);
    }
  };

  const Row = ({ b }: { b: BillRow }) => (
    <li>
      <button onClick={() => setSel(b)} className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-neutral-50">
        <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[b.tone]}`} />
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate">
            {b.vendor} <span className="text-neutral-400 font-normal">· {b.amount}</span>
          </div>
          <div className={`text-[15px] truncate ${b.tone === "red" ? "text-red-700" : "text-neutral-500"}`}>{b.what}: {b.line}</div>
        </div>
        <span className="text-neutral-300 text-xl">›</span>
      </button>
    </li>
  );

  return (
    <>
      {sections.map((sec) =>
        sec.rows.length ? (
          <section key={sec.title}>
            <h2 className={`text-lg font-semibold mb-1 ${sec.muted ? "text-neutral-500" : ""}`}>{sec.title} <span className="text-neutral-500 font-normal">{sec.rows.length}</span></h2>
            {sec.note && <p className="text-neutral-500 text-[15px] mb-2">{sec.note}</p>}
            <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">{sec.rows.map((b) => <Row key={b.id} b={b} />)}</ul>
          </section>
        ) : null,
      )}

      {sel && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-6" onClick={() => setSel(null)}>
          <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-5 md:p-6 shadow-xl space-y-4" onClick={(e) => e.stopPropagation()}>
            <div>
              <div className={`text-sm font-semibold uppercase tracking-wide ${sel.tone === "red" ? "text-red-600" : "text-orange-600"}`}>{sel.what}{sel.paid ? " · paid" : sel.checked ? " · checked" : ""}</div>
              <h2 className="text-2xl font-bold">{sel.vendor}</h2>
              <p className="text-neutral-600 text-lg">{sel.amount}{sel.dueText ? ` · ${sel.dueText}` : ""}</p>
            </div>

            <Block label="What is this">
              {sel.what === "Paid" ? "A receipt for something already paid." : `A ${sel.what.toLowerCase()} from ${sel.vendor}`}
              {sel.billTo ? `, addressed to ${sel.billTo}` : ""}. It arrived {sel.arrived} {sel.via}.
              {sel.number ? ` Invoice number ${sel.number}.` : ""}
              {sel.entity ? ` It looks like it belongs to ${sel.entity}${sel.entityReason ? ` (${sel.entityReason})` : ""}.` : ""}
            </Block>
            <Block label="Where it stands">{sel.paid ? "You marked it as paid." : `${sel.line}.`}{!sel.paid && sel.xeroText ? ` ${sel.xeroText}` : ""}</Block>
            {!sel.paid && !sel.isReceipt && <Block label="What to do">{sel.whatToDo}</Block>}
            {!sel.isReceipt && (
              <Block label="Accounts">
                {sel.hubdoc.sentTo ? `Sent to ${sel.hubdoc.sentTo}'s Xero. It will show as a draft bill there.` : sel.hubdoc.error ? `Couldn't send to Xero: ${sel.hubdoc.error}` : sel.hubdoc.canSend ? "Not sent to Xero yet. If you know which company this is for, press one below and it goes straight to that company's Xero." : "Not sent to Xero yet."}
                {!sel.hubdoc.sentTo && sel.hubdoc.canSend && (
                  <div className="flex flex-wrap gap-2 mt-3">
                    {sel.hubdoc.entities.map((e) => (
                      <button key={e} disabled={busy} onClick={() => send(e)} className="rounded-lg border border-neutral-300 px-4 py-2 font-semibold hover:border-orange-500 hover:text-orange-600 disabled:opacity-40">Send to {e}</button>
                    ))}
                  </div>
                )}
              </Block>
            )}
            {!sel.verified && !sel.isReceipt && <Block label="How to check it">{sel.howToCheck}</Block>}
            {sel.quote && (
              <Block label="The exact line in the document">
                <span className="text-neutral-600">“{sel.quote}”</span>
              </Block>
            )}

            <div className="flex flex-wrap gap-3 pt-1">
              {sel.link && <a href={sel.link} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open email</a>}
              {!sel.paid && !sel.isReceipt && <button disabled={busy} onClick={() => act("paid")} className="rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40">Mark as paid</button>}
              {sel.paid && <button disabled={busy} onClick={() => act("unpaid")} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Not paid after all</button>}
              {!sel.paid && !sel.checked && !sel.isReceipt && <button disabled={busy} onClick={() => act("checked")} className="rounded-lg px-5 py-3 font-semibold text-neutral-700 border border-neutral-300">Checked, it's fine</button>}
              <button disabled={busy} onClick={() => act("dismiss")} className="rounded-lg px-5 py-3 font-semibold text-red-600">Not mine</button>
              <button onClick={() => setSel(null)} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-neutral-50 px-4 py-3">
      <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide mb-1">{label}</div>
      <div className="text-[16px] leading-relaxed">{children}</div>
    </div>
  );
}
