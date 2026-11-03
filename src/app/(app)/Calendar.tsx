"use client";

import { useCallback, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import type { EventClickArg, EventDropArg, DateSelectArg, EventApi } from "@fullcalendar/core";
import type { EventResizeDoneArg } from "@fullcalendar/interaction";

// His calendar. Month, week or list. Drag to move, pull the edge to make longer, tap a day to add,
// tap an event for the full story and the buttons. Orange = from his email (ours). Blue = his own
// Google events, shown for context only.

const KIND: Record<string, string> = { session: "Track session", travel: "Travel", deadline: "Deadline", meeting: "Meeting", other: "Event" };

export default function Calendar({ timezone }: { timezone: string }) {
  const ref = useRef<FullCalendar>(null);
  const [open, setOpen] = useState<EventApi | null>(null);
  const [adding, setAdding] = useState<{ start: string; end: string; allDay: boolean } | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [layers, setLayers] = useState<Record<string, boolean>>({ ebm: true, google: true, events: true, expiry: true, done: true });
  const refetch = () => ref.current?.getApi().refetchEvents();

  const call = useCallback(async (method: string, body: unknown) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/cal", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error((await r.json()).error ?? r.statusText);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const moved = async (arg: EventDropArg | EventResizeDoneArg) => {
    const e = arg.event;
    const ok = await call("PATCH", { id: e.id, start: e.startStr, end: e.endStr || undefined, allDay: e.allDay });
    if (!ok) arg.revert();
    else refetch();
  };
  const add = async () => {
    if (!adding || !title.trim()) return;
    if (await call("POST", { title, start: adding.start, end: adding.end, allDay: adding.allDay })) {
      setAdding(null);
      setTitle("");
      refetch();
    }
  };
  const confirmIt = async () => {
    if (open && (await call("PATCH", { id: open.id, confirm: true }))) {
      setOpen(null);
      refetch();
    }
  };
  const remove = async () => {
    if (!open || !confirm(`Remove "${open.title}" from your calendar?`)) return;
    if (await call("DELETE", { id: open.id })) {
      setOpen(null);
      refetch();
    }
  };

  const fmt = (d: Date | null, allDay: boolean) =>
    d ? new Intl.DateTimeFormat("en-GB", { timeZone: allDay ? "UTC" : timezone, weekday: "short", day: "numeric", month: "short", ...(allDay ? {} : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) }).format(d) : "";
  const whenText = (e: EventApi) => {
    if (e.allDay) {
      const end = e.end ? new Date(e.end.getTime() - 86_400_000) : null;
      return end && end > e.start! ? `${fmt(e.start, true)} to ${fmt(end, true)}` : fmt(e.start, true);
    }
    return `${fmt(e.start, false)}${e.end ? ` to ${new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(e.end)}` : ""}`;
  };

  return (
    <div className="space-y-3">
      {err && <div className="rounded-lg bg-red-50 text-red-700 px-4 py-2">{err}</div>}
      <div className="rounded-xl bg-white border border-neutral-200 p-3 md:p-4 ebm-cal">
        <FullCalendar
          ref={ref}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          initialView="listUpcoming"
          headerToolbar={{ left: "prev,next today", center: "title", right: "listUpcoming,timeGridWeek,dayGridMonth" }}
          buttonText={{ today: "Today", month: "Month", week: "Week" }}
          views={{
            listUpcoming: { type: "list", duration: { days: 14 }, buttonText: "Next 2 weeks", listDayFormat: { weekday: "long", day: "numeric", month: "short" }, listDaySideFormat: false, noEventsContent: "Nothing in the next 2 weeks" },
            timeGridWeek: { slotMinTime: "06:00:00", slotMaxTime: "23:00:00", allDaySlot: true, dayHeaderFormat: { weekday: "short", day: "numeric" } },
            dayGridMonth: { dayMaxEvents: 2 },
          }}
          slotDuration="01:00:00"
          expandRows
          timeZone={timezone}
          firstDay={1}
          height="auto"
          nowIndicator
          editable
          selectable
          selectMirror
          dayMaxEvents={4}
          eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
          slotLabelFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
          events={(info, ok, fail) =>
            fetch(`/api/cal?from=${info.start.toISOString()}&to=${info.end.toISOString()}`)
              .then((r) => r.json())
              .then((evs: { extendedProps?: { layer?: string; done?: boolean } }[]) => ok(evs.filter((e) => layers[e.extendedProps?.layer ?? "ebm"] !== false && (layers.done || !e.extendedProps?.done)) as never))
              .catch(fail)
          }
          eventClassNames={(a) => (a.event.extendedProps.done ? ["ebm-done"] : [])}
          eventContent={(a) => (
            <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
              <input
                type="checkbox"
                checked={!!a.event.extendedProps.done}
                title={a.event.extendedProps.done ? "Untick" : "Tick off"}
                onClick={(e) => e.stopPropagation()}
                onChange={async (e) => {
                  await fetch("/api/cal/tick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: a.event.extendedProps.tickKey, done: e.target.checked }) });
                  refetch();
                }}
                className="h-3.5 w-3.5 shrink-0 accent-neutral-700 cursor-pointer"
              />
              {a.timeText && a.view.type !== "listUpcoming" && <span className="shrink-0">{a.timeText}</span>}
              <span className={`truncate ${a.event.extendedProps.done ? "line-through opacity-60" : ""}`}>{a.event.title}</span>
            </div>
          )}
          eventDrop={moved}
          eventResize={moved}
          select={(s: DateSelectArg) => {
            setTitle("");
            setAdding({ start: s.startStr, end: s.endStr, allDay: s.allDay });
          }}
          eventClick={(a: EventClickArg) => {
            a.jsEvent.preventDefault();
            setOpen(a.event);
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[15px]">
        {([["ebm", "From email", "#FF741F"], ["google", "Your Google calendar", "#3b82f6"], ["events", "Events", "#7c3aed"], ["expiry", "Car part expiry", "#dc2626"], ["done", "Ticked off", "#a3a3a3"]] as const).map(([k, label, color]) => (
          <button
            key={k}
            onClick={() => { setLayers((l) => ({ ...l, [k]: !l[k] })); setTimeout(refetch, 0); }}
            className={`flex items-center gap-2 rounded-full border px-3 py-1.5 ${layers[k] ? "bg-white border-neutral-300" : "bg-neutral-100 border-neutral-200 text-neutral-400 line-through"}`}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
            {label}
          </button>
        ))}
        <span className="text-neutral-500">Tap a colour to hide or show it. Tick the box when something is done.</span>
      </div>

      {adding && (
        <Sheet onClose={() => setAdding(null)}>
          <h2 className="text-xl font-bold mb-1">Add to calendar</h2>
          <p className="text-neutral-500 mb-4">{adding.allDay ? fmt(new Date(adding.start + "T12:00:00Z"), true) : `${fmt(new Date(adding.start), false)} to ${fmt(new Date(adding.end), false)}`}</p>
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="What is it?" className="w-full rounded-lg border border-neutral-300 px-4 py-3 text-lg mb-4" />
          <div className="flex gap-3">
            <Btn onClick={add} disabled={busy || !title.trim()}>Add</Btn>
            <Btn plain onClick={() => setAdding(null)}>Cancel</Btn>
          </div>
        </Sheet>
      )}

      {open && (
        <Sheet onClose={() => setOpen(null)}>
          {open.extendedProps.mine ? <OurEvent e={open} when={whenText(open)} busy={busy} onConfirm={confirmIt} onDelete={remove} onClose={() => setOpen(null)} /> : <TheirEvent e={open} when={whenText(open)} onClose={() => setOpen(null)} />}
        </Sheet>
      )}
    </div>
  );
}

// The full story for something EBM OS found, in plain words, with the buttons.
function OurEvent({ e, when, busy, onConfirm, onDelete, onClose }: { e: EventApi; when: string; busy: boolean; onConfirm: () => void; onDelete: () => void; onClose: () => void }) {
  const p = e.extendedProps;
  const needsCheck = (p.confidence ?? 100) < 80 && !p.confirmed;
  const title = e.title.replace(/^\(check\) /, "");
  return (
    <div className="space-y-4">
      <div>
        <div className="text-sm font-semibold text-orange-600 uppercase tracking-wide">{KIND[p.kind] ?? "Event"}{p.confirmed ? " · confirmed" : ""}</div>
        <h2 className="text-2xl font-bold">{title}</h2>
        <p className="text-neutral-600 text-lg">{when}{p.location ? ` · ${p.location}` : ""}</p>
      </div>

      {p.manual ? (
        <Block label="What is this">You added this yourself.</Block>
      ) : (
        <>
          <Block label="Where it came from">
            <div>Email: <b>{p.emailSubject}</b>{p.emailFrom ? ` from ${p.emailFrom}` : ""}</div>
            {p.sourceName && p.sourceName !== "email body" && <div>In the attachment: {p.sourceName}</div>}
            {p.quote && <div className="mt-1 border-l-2 border-neutral-300 pl-3 text-neutral-600">“{p.quote}”</div>}
          </Block>
          <Block label={needsCheck ? "Needs checking" : "Checked"}>
            {needsCheck ? (
              <>
                Part of this date or time wasn't written out fully in the email, so EBM OS made a careful reading. <b>How to check:</b> open the email and look at the line above. If it's right, press Confirm. If it's wrong, move it or remove it.
              </>
            ) : p.confirmed ? (
              "You confirmed this one."
            ) : (
              "The date and time are written in the email exactly as shown here. Nothing to do unless you know it's changed."
            )}
          </Block>
          {p.inOwnCalendar && <Block label="Note">This is also in your own Google calendar already.</Block>}
        </>
      )}

      <div className="flex flex-wrap gap-3 pt-1">
        {p.link && (
          <a href={p.link} target="_blank" className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">Open email</a>
        )}
        {!p.confirmed && <Btn onClick={onConfirm} disabled={busy}>Confirm it's right</Btn>}
        <Btn plain onClick={onDelete} disabled={busy} danger>Remove</Btn>
        <Btn plain onClick={onClose}>Close</Btn>
      </div>
      <p className="text-neutral-400 text-sm">To change the time, close this and drag the event.</p>
    </div>
  );
}

function TheirEvent({ e, when, onClose }: { e: EventApi; when: string; onClose: () => void }) {
  const p = e.extendedProps;
  return (
    <div className="space-y-4">
      <div>
        <div className="text-sm font-semibold text-blue-600 uppercase tracking-wide">Your Google calendar</div>
        <h2 className="text-2xl font-bold">{e.title}</h2>
        <p className="text-neutral-600 text-lg">{when}{p.location ? ` · ${p.location}` : ""}</p>
      </div>
      <Block label="What is this">{p.layer === "events" ? "A race weekend or test from your Events page. Open it to see the cars, drivers and crew, and whether every car is legal." : "One of your own events. EBM OS shows it so you see everything in one place, but doesn't change it. Edit it in Google Calendar."}</Block>
      <div className="flex flex-wrap gap-3 pt-1">
        {p.link && <a href={p.link} target={p.layer === "events" ? undefined : "_blank"} className="rounded-lg bg-neutral-900 text-white px-5 py-3 font-semibold">{p.layer === "events" ? "Open the event" : "Open in Google Calendar"}</a>}
        <Btn plain onClick={onClose}>Close</Btn>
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

function Btn({ children, onClick, disabled, plain, danger }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; plain?: boolean; danger?: boolean }) {
  const cls = plain ? `rounded-lg px-5 py-3 font-semibold ${danger ? "text-red-600" : "text-neutral-500"}` : "rounded-lg bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40";
  return (
    <button onClick={onClick} disabled={disabled} className={cls}>
      {children}
    </button>
  );
}

function Sheet({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-6" onClick={onClose}>
      <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-5 md:p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
