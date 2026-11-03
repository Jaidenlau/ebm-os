"use client";

import { useEffect, useRef, useState } from "react";

// Ask EBM OS anything about his calendar and bills. Type, or tap the mic and speak.
type Msg = { role: "user" | "assistant"; content: string };

const EXAMPLES = ["What's on this week?", "Which cars can't race?", "What does Andrew still owe me?", "Any big bills this week?"];

export default function Chat({ compact = false }: { compact?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const rec = useRef<{ start: () => void; stop: () => void } | null>(null);

  useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    setCanSpeak(!!SR);
  }, []);
  useEffect(() => bottom.current?.scrollIntoView({ behavior: "smooth" }), [msgs, busy]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    setQ("");
    const history = msgs;
    setMsgs((m) => [...m, { role: "user", content: question }]);
    setBusy(true);
    try {
      const r = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question, history }) });
      const d = await r.json();
      setMsgs((m) => [...m, { role: "assistant", content: r.ok ? d.answer : d.error }]);
    } catch {
      setMsgs((m) => [...m, { role: "assistant", content: "Couldn't reach the server. Try again." }]);
    } finally {
      setBusy(false);
    }
  };

  const speak = () => {
    const w = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) return;
    if (listening) {
      rec.current?.stop();
      setListening(false);
      return;
    }
    const r = new SR();
    r.lang = "en-GB";
    r.interimResults = false;
    r.onresult = (ev) => {
      const text = ev.results[0][0].transcript;
      setListening(false);
      send(text);
    };
    r.onerror = () => setListening(false);
    r.onend = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  };

  // Turn bare links into tappable ones.
  const render = (t: string) =>
    t.split(/(https?:\/\/\S+)/g).map((part, i) =>
      /^https?:\/\//.test(part) ? (
        <a key={i} href={part} target="_blank" className="underline text-orange-600 break-all">
          {part.includes("mail.google.com") ? "open email" : part}
        </a>
      ) : (
        <span key={i}>{part}</span>
      ),
    );

  return (
    <div className={compact ? "flex flex-col h-full" : "flex flex-col h-[calc(100vh-9rem)] md:h-[calc(100vh-8rem)]"}>
      <div className="flex-1 overflow-y-auto space-y-3 pb-4">
        {msgs.length === 0 && (
          <div className="text-neutral-500 space-y-3 pt-4">
            <p>Hi, I&apos;m Timmy. Ask me about your calendar, bills, team, cars or emails. For example:</p>
            <div className="flex flex-wrap gap-2">
              {EXAMPLES.map((e) => (
                <button key={e} onClick={() => send(e)} className="rounded-full border border-neutral-300 px-4 py-2 hover:border-orange-500 hover:text-orange-600">
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`max-w-[85%] rounded-2xl px-4 py-3 whitespace-pre-wrap leading-relaxed ${m.role === "user" ? "ml-auto bg-neutral-900 text-white" : "bg-white border border-neutral-200"}`}>
            {m.role === "user" ? m.content : render(m.content)}
          </div>
        ))}
        {busy && <div className="max-w-[85%] rounded-2xl px-4 py-3 bg-white border border-neutral-200 text-neutral-400">Looking…</div>}
        <div ref={bottom} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(q);
        }}
        className="flex gap-2 pt-3 border-t border-neutral-200 bg-[#fafafa]"
      >
        {canSpeak && (
          <button type="button" onClick={speak} className={`shrink-0 rounded-xl px-4 text-xl ${listening ? "bg-red-600 text-white" : "bg-white border border-neutral-300"}`} title="Speak">
            {listening ? "●" : "🎤"}
          </button>
        )}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={listening ? "Listening…" : "Ask anything…"} className={`flex-1 min-w-0 rounded-xl border border-neutral-300 px-4 py-3 bg-white ${compact ? "text-base" : "text-lg"}`} />
        <button type="submit" disabled={busy || !q.trim()} className="rounded-xl bg-orange-500 text-white px-5 py-3 font-semibold disabled:opacity-40">
          Ask
        </button>
      </form>
    </div>
  );
}

type SpeechRec = {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
