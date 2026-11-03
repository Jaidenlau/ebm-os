"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FeedItem } from "@/jobs/feed";

const BADGE: Record<FeedItem["urgency"], string> = { now: "bg-red-600 text-white", soon: "bg-amber-400 text-neutral-900", later: "bg-neutral-100 text-neutral-600" };
const TAG: Record<FeedItem["tag"], string> = { Calendar: "text-orange-600", "To confirm": "text-red-700", Team: "text-blue-700", Expiry: "text-red-700", Bill: "text-green-700" };
const SECTIONS: [FeedItem["urgency"], string][] = [["now", "Now"], ["soon", "This week"], ["later", "Later"]];

export default function Feed({ items }: { items: FeedItem[] }) {
  const router = useRouter();
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [showLater, setShowLater] = useState(false);
  const tick = async (key: string) => {
    setGone((g) => new Set(g).add(key));
    await fetch("/api/cal/tick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, done: true }) });
    router.refresh();
  };
  const live = items.filter((i) => !gone.has(i.key));

  return (
    <>
      {SECTIONS.map(([u, title]) => {
        const list = live.filter((i) => i.urgency === u);
        if (!list.length) return null;
        const shown = u === "later" && !showLater ? list.slice(0, 8) : list;
        return (
          <section key={u}>
            <h2 className="text-lg font-semibold text-neutral-500 mb-2">{title} <span className="font-normal">{list.length}</span></h2>
            <ul className="rounded-xl bg-white border border-neutral-200 divide-y divide-neutral-100">
              {shown.map((i) => {
                const body = (
                  <>
                    <span className={`shrink-0 rounded-md px-2 py-0.5 text-sm font-semibold w-24 text-center ${BADGE[i.urgency]}`}>{i.when}</span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{i.title}</div>
                      <div className="text-[15px] text-neutral-500 truncate">
                        <span className={`font-semibold ${TAG[i.tag]}`}>{i.tag}</span> · {i.sub}
                      </div>
                    </div>
                    <span className="text-neutral-300 text-xl">›</span>
                  </>
                );
                return (
                  <li key={i.key} className="flex items-center gap-1 pl-3">
                    <input type="checkbox" title="Tick off" onChange={() => tick(i.key)} className="h-4 w-4 shrink-0 accent-neutral-700 cursor-pointer" />
                    {i.external ? (
                      <a href={i.href} target="_blank" className="flex-1 min-w-0 flex items-center gap-3 px-2 py-3 hover:bg-neutral-50">{body}</a>
                    ) : (
                      <Link href={i.href} className="flex-1 min-w-0 flex items-center gap-3 px-2 py-3 hover:bg-neutral-50">{body}</Link>
                    )}
                  </li>
                );
              })}
            </ul>
            {u === "later" && list.length > 8 && (
              <button onClick={() => setShowLater((v) => !v)} className="mt-2 text-neutral-500 hover:text-neutral-900">{showLater ? "Show less" : `Show all ${list.length}`}</button>
            )}
          </section>
        );
      })}
    </>
  );
}
