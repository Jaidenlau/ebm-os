"use client";

import { useState } from "react";
import { askAction, askManyAction, addAskAction, chaseAction, staffPhoneAction } from "../actions";

export type Tone = "red" | "amber" | "green" | "none" | "grey";
export type AskItem = {
  id: string;
  what: string;
  quote: string | null;
  fromForward: boolean;
  subject: string | null;
  asked: string;
  status: "waiting" | "replied" | "done" | "dropped";
  tone: Tone;
  line: string;
  stand: string;
  reply: string | null;
  emailLink: string | null;
  replyLink: string | null;
  also: string[];
  manual: boolean;
  part?: boolean;
};
export type Row =
  | { key: string; kind: "one"; item: AskItem }
  | { key: string; kind: "group"; subject: string; items: AskItem[]; tone: Tone; line: string; emailLink: string | null };
export type PersonBlock = { name: string; email: string; phone: string | null; waiting: number; overdue: number; answered: number; rows: Row[]; chase: { ids: string[]; text: string; whatsapp: string; email: string } | null };
type Op = "done" | "drop" | "reopen" | "still_waiting";

const DOT: Record<Tone, string> = { red: "bg-red-600", amber: "bg-amber-400", green: "bg-green-500", grey: "bg-neutral-300", none: "bg-neutral-200" };

export default function Waiting({ people, done, staff }: { people: PersonBlock[]; done: AskItem[]; staff: { name: string; email: string }[] }) {
  const [one, setOne] = useState<AskItem | null>(null);
  const [group, setGroup] = useState<Extract<Row, { kind: "group" }> | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const act = (id: string, op: Op) =>
    run(async () => {
      if (op === "drop" && !confirm("Take this off the list? Use this if it isn't really something you asked for.")) return;
      await askAction(id, op);
      setOne(null);
      setGroup((g) => (g ? { ...g, items: g.items.filter((i) => i.id !== id) } : g));
    });

  const total = people.reduce((s, p) => s + p.waiting, 0);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {people.map((p) => (
          <a key={p.email} href={`#${p.email}`} className={`rounded-full px-4 py-2 font-semibold border ${p.overdue ? "border-red-300 bg-red-50 text-red-700" : "border-neutral-200 bg-white"}`}>
            {p.name} <span className="font-normal text-neutral-500">{p.waiting}{p.overdue ? `, ${p.overdue} late` : ""}</span>
          </a>
        ))}
        <button onClick={() => setAdding(true)} className="rounded-full bg-orange-500 text-white px-4 py-2 font-semibold ml-auto">+ Add a request</button>
      </div>

      {total === 0 && people.length === 0 && <p className="text-neutral-500 py-10 text-center">Nobody owes you anything right now.</p>}

      {people.map((p) => (
        <section key={p.email} id={p.email} className="scroll-mt-4">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <h2 className="text-lg font-semibold mr-auto">
              {p.name}{" "}
              <span className="text-neutral-500 font-normal">
                {p.waiting ? `${p.waiting} open` : "all answered"}
                {p.overdue ? <span className="text-red-600">, {p.overdue} late</span> : null}
                {p.answered ? `, ${p.answered} answered` : ""}
              </span>
            </h2>
            {p.chase && <ChaseButtons p={p} />}
          </div>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
            {p.rows.map((r) =>
              r.kind === "one" ? (
                <li key={r.key}>
                  <button onClick={() => setOne(r.item)} className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-neutral-50">
                    <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[r.item.tone]}`} />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">
                        {r.item.what}
                        {r.item.also.length > 0 && <span className="text-neutral-400 font-normal"> · with {r.item.also.join(", ")}</span>}
                      </div>
                      <div className={`text-[15px] truncate ${r.item.tone === "red" ? "text-red-700" : r.item.tone === "green" ? "text-green-700" : "text-neutral-500"}`}>{r.item.line}</div>
                    </div>
                    <span className="text-neutral-300 text-xl">›</span>
                  </button>
                </li>
              ) : (
                <li key={r.key}>
                  <button onClick={() => setGroup(r)} className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-neutral-50">
                    <span className={`h-3 w-3 rounded-full shrink-0 ${DOT[r.tone]}`} />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{r.key === "expiry" ? r.subject : `“${r.subject}”`}</div>
                      <div className={`text-[15px] truncate ${r.tone === "red" ? "text-red-700" : "text-neutral-500"}`}>{r.line}</div>
                    </div>
                    <span className="text-neutral-300 text-xl">›</span>
                  </button>
                </li>
              ),
            )}
          </ul>
        </section>
      ))}

      {done.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Done</h2>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
            {done.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-4 py-3">
                <span className="h-3 w-3 rounded-full shrink-0 bg-neutral-300" />
                <div className="min-w-0 flex-1 text-neutral-500">
                  <div className="truncate">{d.what}</div>
                  <div className="text-[15px]">{d.line}</div>
                </div>
                <button disabled={busy} onClick={() => act(d.id, "reopen")} className="text-neutral-500 hover:text-neutral-900 font-semibold px-2">Undo</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {one && (
        <Sheet onClose={() => setOne(null)}>
          <div>
            <div className={`text-sm font-semibold uppercase tracking-wide ${one.tone === "red" ? "text-red-600" : one.status === "replied" ? "text-green-700" : "text-orange-600"}`}>
              {one.status === "replied" ? "Answered" : "No answer yet"}
              {one.also.length ? ` · also asked ${one.also.join(", ")}` : ""}
            </div>
            <h2 className="text-2xl font-bold">{one.what}</h2>
            <p className="text-neutral-600 text-lg">{one.line}</p>
          </div>
          {one.quote && (
            <Block label={one.fromForward ? "You forwarded this with no note" : "What you wrote"}>
              <span className="text-neutral-700">“{one.quote}”</span>
              {one.subject && <div className="text-neutral-500 text-[15px] mt-1">In “{one.subject}”, {one.asked}</div>}
            </Block>
          )}
          {one.reply && <Block label="Their answer"><span className="text-neutral-700">{one.reply}</span></Block>}
          <Block label="Where it stands">{one.stand}</Block>
          <div className="flex flex-wrap gap-3 pt-1">
            {one.replyLink && one.status === "replied" && <a href={one.replyLink} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open their answer</a>}
            {one.emailLink && <a href={one.emailLink} target="_blank" className={one.replyLink && one.status === "replied" ? "rounded-lg border border-neutral-300 px-5 py-3 font-semibold" : "rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold"}>Open your email</a>}
            <button disabled={busy} onClick={() => act(one.id, "done")} className="rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40">Done</button>
            {one.status === "replied" && <button disabled={busy} onClick={() => act(one.id, "still_waiting")} className="rounded-lg border border-neutral-300 px-5 py-3 font-semibold disabled:opacity-40">Still waiting</button>}
            <button disabled={busy} onClick={() => act(one.id, "drop")} className="rounded-lg px-5 py-3 font-semibold text-red-600">Not a request</button>
            <button onClick={() => setOne(null)} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
          </div>
        </Sheet>
      )}

      {group && (
        <Sheet onClose={() => setGroup(null)}>
          <div>
            <div className="text-sm font-semibold uppercase tracking-wide text-orange-600">{group.key === "expiry" ? `${group.items.length} parts · from the vehicle data sheet` : `${group.items.length} things in one email`}</div>
            <h2 className="text-2xl font-bold">{group.key === "expiry" ? group.subject : `“${group.subject}”`}</h2>
            <p className="text-neutral-600 text-lg">{group.line}</p>
          </div>
          <ul className="rounded-lg border border-neutral-200 divide-y divide-neutral-100">
            {group.items.map((i) => (
              <li key={i.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${DOT[i.tone]}`} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{i.what}</div>
                  {i.status === "replied" && <div className="text-[15px] text-green-700 truncate">{i.line}</div>}
                </div>
                <button disabled={busy} onClick={() => act(i.id, "done")} className="rounded-lg border border-neutral-300 px-3 py-1.5 font-semibold text-[15px] hover:border-orange-500 hover:text-orange-600 disabled:opacity-40">Done</button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-3 pt-1">
            {group.emailLink && <a href={group.emailLink} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open your email</a>}
            <button
              disabled={busy || !group.items.length}
              onClick={() => run(async () => { await askManyAction(group.items.map((i) => i.id), "done"); setGroup(null); })}
              className="rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40"
            >
              All done
            </button>
            <button onClick={() => setGroup(null)} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
          </div>
        </Sheet>
      )}

      {adding && <AddSheet staff={staff} onClose={() => setAdding(false)} />}
    </>
  );
}

function ChaseButtons({ p }: { p: PersonBlock }) {
  const [preview, setPreview] = useState(false);
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);
  const c = p.chase!;
  const mark = () => { chaseAction(c.ids).catch(() => {}); };
  return (
    <>
      <a href={c.whatsapp} target="_blank" onClick={mark} className="rounded-lg bg-green-600 text-white px-4 py-2 font-semibold text-[15px]">Chase {p.name} on WhatsApp</a>
      <a href={c.email} target="_blank" onClick={mark} className="rounded-lg border border-neutral-300 bg-white px-3 py-2 font-semibold text-[15px]">Email</a>
      <button onClick={() => setPreview((v) => !v)} className="text-neutral-500 text-[15px] px-1">{preview ? "Hide" : "See message"}</button>
      {preview && (
        <div className="basis-full rounded-lg bg-white border border-neutral-200 px-4 py-3 space-y-3">
          <pre className="whitespace-pre-wrap font-sans text-[15px] text-neutral-700">{c.text}</pre>
          {!p.phone && (
            <div className="flex flex-wrap items-center gap-2 text-[15px]">
              <span className="text-neutral-500">Add {p.name}&apos;s WhatsApp number so the message opens straight in their chat:</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+65 9123 4567" className="rounded-lg border border-neutral-300 px-3 py-1.5 w-44" />
              <button disabled={saving || phone.replace(/\D/g, "").length < 7} onClick={async () => { setSaving(true); try { await staffPhoneAction(p.email, p.name, phone); } finally { setSaving(false); } }} className="rounded-lg border border-neutral-300 px-3 py-1.5 font-semibold disabled:opacity-40">Save</button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function AddSheet({ staff, onClose }: { staff: { name: string; email: string }[]; onClose: () => void }) {
  const [who, setWho] = useState<string[]>([]);
  const [what, setWhat] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toggle = (e: string) => setWho((w) => (w.includes(e) ? w.filter((x) => x !== e) : [...w, e]));
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await addAskAction(who, what, due || null);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={onClose}>
      <h2 className="text-2xl font-bold">Add a request</h2>
      <p className="text-neutral-500 -mt-2">For something you asked by phone or WhatsApp. Requests you send by email are added on their own.</p>
      <div>
        <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide mb-2">Who</div>
        <div className="flex flex-wrap gap-2">
          {staff.map((s) => (
            <button key={s.email} onClick={() => toggle(s.email)} className={`rounded-lg px-4 py-2 font-semibold border ${who.includes(s.email) ? "bg-neutral-900 text-white border-neutral-900" : "border-neutral-300"}`}>
              {s.name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide mb-2">What</div>
        <textarea value={what} onChange={(e) => setWhat(e.target.value)} rows={2} placeholder="e.g. Send the Sepang freight documents" className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-[17px]" />
      </div>
      <div>
        <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide mb-2">By when (optional)</div>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="rounded-lg border border-neutral-300 px-3 py-2 text-[17px]" />
      </div>
      {err && <p className="text-red-600">{err}</p>}
      <div className="flex gap-3 pt-1">
        <button disabled={busy || !who.length || !what.trim()} onClick={save} className="rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40">Add</button>
        <button onClick={onClose} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Cancel</button>
      </div>
    </Sheet>
  );
}

function Sheet({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-6" onClick={onClose}>
      <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-5 md:p-6 shadow-xl space-y-4" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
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
