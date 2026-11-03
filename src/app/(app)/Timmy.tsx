"use client";

import { useState } from "react";
import Chat from "./ask/Chat";

// Timmy: the little helper in the bottom-right corner of every page. Type or talk; he answers from
// Earl's calendar, bills, team tasks, expiries and emails. The conversation stays while he moves
// between pages.
export default function Timmy() {
  const [open, setOpen] = useState(false);
  return (
    <>
      {open && (
        <div className="fixed z-40 inset-x-0 bottom-0 md:inset-x-auto md:right-5 md:bottom-24 md:w-[420px] h-[80vh] md:h-[620px] bg-[#fafafa] md:rounded-2xl rounded-t-2xl shadow-2xl border border-neutral-200 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 bg-neutral-900 text-white">
            <div className="flex items-center gap-2">
              <span className="h-8 w-8 rounded-full bg-orange-500 flex items-center justify-center font-bold">T</span>
              <div>
                <div className="font-semibold leading-tight">Timmy</div>
                <div className="text-[13px] text-neutral-400 leading-tight">Ask me anything, type or talk</div>
              </div>
            </div>
            <button onClick={() => setOpen(false)} className="text-neutral-400 hover:text-white text-2xl leading-none px-2" aria-label="Close">×</button>
          </div>
          <div className="flex-1 min-h-0 px-3 pb-3">
            <Chat compact />
          </div>
        </div>
      )}
      <button
        onClick={() => setOpen((o) => !o)}
        className="fixed z-50 right-4 bottom-4 md:right-5 md:bottom-5 h-14 rounded-full bg-orange-500 text-white shadow-xl flex items-center gap-2 pl-2 pr-4 font-semibold hover:bg-orange-600"
        aria-label="Ask Timmy"
      >
        <span className="h-10 w-10 rounded-full bg-white text-orange-600 flex items-center justify-center text-lg font-bold">T</span>
        {open ? "Close" : "Ask Timmy"}
      </button>
    </>
  );
}
