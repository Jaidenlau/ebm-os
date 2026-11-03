"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavCounts = Partial<Record<"confirm" | "team" | "expiry" | "events" | "bills", { n: number; red: boolean }>>;

const NAV: { href: string; label: string; key?: keyof NavCounts }[] = [
  { href: "/calendar", label: "Calendar" },
  { href: "/", label: "Coming up" },
  { href: "/confirm", label: "To confirm", key: "confirm" },
  { href: "/team", label: "Team tasks", key: "team" },
  { href: "/expiry", label: "Expiry", key: "expiry" },
  { href: "/events", label: "Events", key: "events" },
  { href: "/bills", label: "Bills", key: "bills" },
];

export default function Nav({ counts }: { counts: NavCounts }) {
  const path = usePathname();
  return (
    <>
      {NAV.map((n) => {
        const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
        const c = n.key ? counts[n.key] : undefined;
        return (
          <Link key={n.href} href={n.href} className={`flex items-center justify-between gap-2 px-3 py-2 md:py-3 rounded-lg text-base md:text-lg font-medium shrink-0 ${active ? "bg-neutral-800 text-white" : "text-neutral-200 hover:bg-neutral-800"}`}>
            <span>{n.label}</span>
            {c && c.n > 0 && <span className={`min-w-6 h-6 px-1.5 rounded-full text-[13px] font-bold flex items-center justify-center ${c.red ? "bg-red-600 text-white" : "bg-neutral-700 text-neutral-200"}`}>{c.n}</span>}
          </Link>
        );
      })}
    </>
  );
}
