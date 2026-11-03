"use client";

import { useState } from "react";
import type { EventCar, EventCrew } from "@/db/schema";
import { saveEventAction, cancelEventAction } from "../actions";

export type EventView = {
  id: string;
  name: string;
  series: string | null;
  venue: string | null;
  startDate: string;
  endDate: string;
  when: string;
  daysAway: number;
  status: string;
  notes: string | null;
  cars: EventCar[];
  crew: EventCrew[];
  checks: { tab: string; ok: boolean; problems: string[]; warnings: string[] }[];
  blocked: number;
  warned: number;
  chase: { text: string; whatsapp: string; to: string } | null;
};
type Car = { tab: string; what: string };
type Person = { name: string; email: string };
type Suggestion = { name: string; start: string; end: string; venue: string | null; when: string };
type Draft = { id?: string; name: string; series: string; venue: string; startDate: string; endDate: string; status: string; notes: string; cars: EventCar[]; crew: EventCrew[] };

const blank = (): Draft => ({ name: "", series: "", venue: "", startDate: "", endDate: "", status: "planned", notes: "", cars: [], crew: [] });

export default function Events({ events, cars, staff, suggestions }: { events: EventView[]; cars: Car[]; staff: Person[]; suggestions: Suggestion[] }) {
  const [edit, setEdit] = useState<Draft | null>(null);
  const [sel, setSel] = useState<EventView | null>(null);
  const upcoming = events.filter((e) => e.daysAway >= -1 || e.endDate >= new Date().toISOString().slice(0, 10));
  const past = events.filter((e) => !upcoming.includes(e));
  const bad = upcoming.filter((e) => e.blocked);

  const openEdit = (e?: EventView) =>
    setEdit(e ? { id: e.id, name: e.name, series: e.series ?? "", venue: e.venue ?? "", startDate: e.startDate, endDate: e.endDate, status: e.status, notes: e.notes ?? "", cars: e.cars, crew: e.crew } : blank());

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Events</h1>
          <p className="text-neutral-500 mt-1">Race weekends and tests: which cars go, who drives, who goes. Any car that isn&apos;t legal on the day turns the event red.</p>
        </div>
        <button onClick={() => { setSel(null); openEdit(); }} className="rounded-full bg-orange-500 text-white px-4 py-2 font-semibold">+ Add an event</button>
      </div>

      {bad.length > 0 && (
        <div className="rounded-xl border-2 border-red-500 bg-red-50 px-4 py-3">
          <div className="font-bold text-red-700 text-lg">{bad.length === 1 ? "A car going to an event can't race" : `Cars going to ${bad.length} events can't race`}</div>
          {bad.map((e) => (
            <div key={e.id} className="text-red-800 mt-1">
              <b>{e.name}</b> ({e.when}): {e.checks.filter((c) => !c.ok).map((c) => `${c.tab}, ${c.problems[0]?.replace(/^([A-Z])(?=[a-z])/, (m) => m.toLowerCase()) ?? "not ready"}`).join("; ")}
            </div>
          ))}
        </div>
      )}

      {upcoming.length === 0 && <p className="text-neutral-500 py-6 text-center">No events yet. Add one, or pick one found in your calendar below.</p>}
      {upcoming.length > 0 && (
        <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
          {upcoming.map((e) => <EventRow key={e.id} e={e} onOpen={() => setSel(e)} />)}
        </ul>
      )}

      {suggestions.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Found in your calendar</h2>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
            {suggestions.map((s) => (
              <li key={s.name + s.start} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{s.name}</div>
                  <div className="text-[15px] text-neutral-500">{s.when}{s.venue ? ` · ${s.venue}` : ""}</div>
                </div>
                <button onClick={() => setEdit({ ...blank(), name: s.name, startDate: s.start, endDate: s.end, venue: s.venue ?? "" })} className="rounded-lg border border-neutral-300 px-3 py-1.5 font-semibold">Make it an event</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {past.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-neutral-500 mb-2">Recent</h2>
          <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100 opacity-70">{past.map((e) => <EventRow key={e.id} e={e} onOpen={() => setSel(e)} />)}</ul>
        </section>
      )}

      {sel && !edit && <EventSheet e={sel} onClose={() => setSel(null)} onEdit={() => openEdit(sel)} />}
      {edit && <EditSheet draft={edit} cars={cars} staff={staff} onClose={() => { setEdit(null); setSel(null); }} />}
    </div>
  );
}

function EventRow({ e, onOpen }: { e: EventView; onOpen: () => void }) {
  const dot = e.blocked ? "bg-red-600" : e.warned ? "bg-amber-400" : e.cars.length ? "bg-green-500" : "bg-neutral-300";
  return (
    <li>
      <button onClick={onOpen} className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-neutral-50">
        <span className={`h-3 w-3 rounded-full shrink-0 ${dot}`} />
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate">
            {e.name}
            {e.status === "confirmed" && <span className="ml-2 text-[13px] font-semibold text-green-700 align-middle">CONFIRMED</span>}
          </div>
          <div className={`text-[15px] truncate ${e.blocked ? "text-red-700" : "text-neutral-500"}`}>
            {e.when}
            {e.venue ? ` · ${e.venue}` : ""}
            {e.daysAway > 0 ? ` · in ${e.daysAway} days` : e.daysAway === 0 ? " · today" : ""}
            {" · "}
            {e.cars.length ? `${e.cars.length} car${e.cars.length > 1 ? "s" : ""}${e.blocked ? `, ${e.blocked} can't race` : e.warned ? ", parts expiring soon after" : ", all legal"}` : "no cars yet"}
            {e.crew.length ? ` · ${e.crew.length} crew` : ""}
          </div>
        </div>
        <span className="text-neutral-300 text-xl">›</span>
      </button>
    </li>
  );
}

function EventSheet({ e, onClose, onEdit }: { e: EventView; onClose: () => void; onEdit: () => void }) {
  const [msg, setMsg] = useState(false);
  return (
    <Sheet onClose={onClose}>
      <div>
        <div className={`text-sm font-semibold uppercase tracking-wide ${e.blocked ? "text-red-600" : "text-orange-600"}`}>{e.blocked ? "Not ready: a car can't race" : e.status === "confirmed" ? "Confirmed" : "Planned"}</div>
        <h2 className="text-2xl font-bold">{e.name}</h2>
        <p className="text-neutral-600">{[e.when, e.venue, e.series].filter(Boolean).join(" · ")}</p>
      </div>
      <Block label="Cars">
        {e.checks.length === 0 && <span className="text-neutral-500">No cars picked yet.</span>}
        <ul className="space-y-2">
          {e.checks.map((c) => (
            <li key={c.tab}>
              <div className="font-semibold">
                <span className={`inline-block h-2.5 w-2.5 rounded-full mr-2 ${c.ok ? (c.warnings.length ? "bg-amber-400" : "bg-green-500") : "bg-red-600"}`} />
                {c.tab}
                {e.cars.find((x) => x.tab === c.tab)?.driver ? <span className="font-normal text-neutral-500"> · {e.cars.find((x) => x.tab === c.tab)!.driver}</span> : null}
              </div>
              {c.ok && !c.warnings.length && <div className="text-green-700 text-[15px] ml-4">Every safety part is in date.</div>}
              {c.problems.map((p) => <div key={p} className="text-red-700 text-[15px] ml-4">{p}</div>)}
              {c.warnings.map((p) => <div key={p} className="text-amber-700 text-[15px] ml-4">{p}</div>)}
            </li>
          ))}
        </ul>
        {e.chase && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <a href={e.chase.whatsapp} target="_blank" className="rounded-lg bg-green-600 text-white px-4 py-2 font-semibold">Send {e.chase.to} what must be renewed</a>
            <button onClick={() => setMsg((v) => !v)} className="text-neutral-500">{msg ? "Hide" : "See message"}</button>
            {msg && <pre className="basis-full whitespace-pre-wrap font-sans text-[15px] text-neutral-700 bg-white rounded-lg px-3 py-2 border border-neutral-200">{e.chase.text}</pre>}
          </div>
        )}
      </Block>
      <Block label="Crew">{e.crew.length ? e.crew.map((c) => `${c.name}${c.role ? ` (${c.role})` : ""}`).join(", ") : <span className="text-neutral-500">No one picked yet.</span>}</Block>
      {e.notes && <Block label="Notes"><span className="whitespace-pre-wrap">{e.notes}</span></Block>}
      <div className="flex flex-wrap gap-3 pt-1">
        <button onClick={onEdit} className="rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold">Edit</button>
        <button onClick={onClose} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
      </div>
    </Sheet>
  );
}

function EditSheet({ draft, cars, staff, onClose }: { draft: Draft; cars: Car[]; staff: Person[]; onClose: () => void }) {
  const [d, setD] = useState<Draft>(draft);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toggleCar = (tab: string) => setD((x) => ({ ...x, cars: x.cars.some((c) => c.tab === tab) ? x.cars.filter((c) => c.tab !== tab) : [...x.cars, { tab, driver: null }] }));
  const setDriver = (tab: string, driver: string) => setD((x) => ({ ...x, cars: x.cars.map((c) => (c.tab === tab ? { ...c, driver } : c)) }));
  const togglePerson = (p: Person) => setD((x) => ({ ...x, crew: x.crew.some((c) => c.email === p.email) ? x.crew.filter((c) => c.email !== p.email) : [...x.crew, { email: p.email, name: p.name, role: null }] }));
  const setRole = (email: string, role: string) => setD((x) => ({ ...x, crew: x.crew.map((c) => (c.email === email ? { ...c, role } : c)) }));
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await saveEventAction({ ...d, endDate: d.endDate || d.startDate });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const input = "w-full rounded-lg border border-neutral-300 px-3 py-2 text-[16px] bg-white";
  return (
    <Sheet onClose={onClose}>
      <h2 className="text-2xl font-bold">{d.id ? "Edit event" : "Add an event"}</h2>
      <div className="grid gap-3">
        <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Name, e.g. FIA GT World Cup Macau" className={input} />
        <div className="grid grid-cols-2 gap-3">
          <label className="text-[15px] text-neutral-500">From<input type="date" value={d.startDate} onChange={(e) => setD({ ...d, startDate: e.target.value })} className={input} /></label>
          <label className="text-[15px] text-neutral-500">To<input type="date" value={d.endDate} onChange={(e) => setD({ ...d, endDate: e.target.value })} className={input} /></label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <input value={d.venue} onChange={(e) => setD({ ...d, venue: e.target.value })} placeholder="Where (track)" className={input} />
          <input value={d.series} onChange={(e) => setD({ ...d, series: e.target.value })} placeholder="Series (optional)" className={input} />
        </div>
        <div className="flex gap-2">
          {["planned", "confirmed"].map((s) => (
            <button key={s} onClick={() => setD({ ...d, status: s })} className={`rounded-lg px-4 py-2 font-semibold border ${d.status === s ? "bg-neutral-900 text-white border-neutral-900" : "border-neutral-300"}`}>{s === "planned" ? "Planned" : "Confirmed"}</button>
          ))}
        </div>
      </div>
      <Block label="Cars going (and who drives)">
        {cars.length === 0 && <span className="text-neutral-500">The vehicle data sheet hasn&apos;t been read yet.</span>}
        <ul className="space-y-1.5">
          {cars.map((c) => {
            const on = d.cars.find((x) => x.tab === c.tab);
            return (
              <li key={c.tab} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 min-w-48 cursor-pointer">
                  <input type="checkbox" checked={!!on} onChange={() => toggleCar(c.tab)} className="h-4 w-4 accent-orange-500" />
                  <span className="font-medium">{c.tab}</span>
                </label>
                {on && <input value={on.driver ?? ""} onChange={(e) => setDriver(c.tab, e.target.value)} placeholder="Driver(s)" className="flex-1 min-w-40 rounded-lg border border-neutral-300 px-2 py-1 text-[15px] bg-white" />}
              </li>
            );
          })}
        </ul>
      </Block>
      <Block label="Crew going">
        <ul className="space-y-1.5">
          {staff.map((p) => {
            const on = d.crew.find((x) => x.email === p.email);
            return (
              <li key={p.email} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 min-w-48 cursor-pointer">
                  <input type="checkbox" checked={!!on} onChange={() => togglePerson(p)} className="h-4 w-4 accent-orange-500" />
                  <span className="font-medium">{p.name}</span>
                </label>
                {on && <input value={on.role ?? ""} onChange={(e) => setRole(p.email, e.target.value)} placeholder="Role, e.g. team manager" className="flex-1 min-w-40 rounded-lg border border-neutral-300 px-2 py-1 text-[15px] bg-white" />}
              </li>
            );
          })}
        </ul>
      </Block>
      <textarea value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} rows={2} placeholder="Notes (optional)" className={input} />
      {err && <p className="text-red-600">{err}</p>}
      <div className="flex flex-wrap gap-3 pt-1">
        <button disabled={busy || !d.name.trim() || !d.startDate} onClick={save} className="rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40">Save</button>
        {d.id && <button disabled={busy} onClick={async () => { if (confirm("Cancel this event?")) { await cancelEventAction(d.id!); onClose(); } }} className="rounded-lg px-5 py-3 font-semibold text-red-600">Cancel event</button>}
        <button onClick={onClose} className="rounded-lg px-5 py-3 font-semibold text-neutral-500">Close</button>
      </div>
    </Sheet>
  );
}

function Sheet({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-6" onClick={onClose}>
      <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-5 md:p-6 shadow-xl space-y-4" onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>
  );
}

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-neutral-50 px-4 py-3">
      <div className="text-sm font-semibold text-neutral-500 uppercase tracking-wide mb-1.5">{label}</div>
      <div className="text-[16px] leading-relaxed">{children}</div>
    </div>
  );
}
