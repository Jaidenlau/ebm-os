import Link from "next/link";
import { requireSession, clearSession } from "@/lib/session";
import { redirect } from "next/navigation";

async function logout() {
  "use server";
  await clearSession();
  redirect("/login");
}

// Full width, nothing wasted: a narrow menu down the left, the content fills the rest.
// Big type throughout; one line per item; details behind a tap.
const NAV = [
  { href: "/", label: "Calendar" },
  { href: "/needs", label: "Needs you" },
  { href: "/ask", label: "Ask" },
  { href: "/upcoming", label: "Coming up" },
  { href: "/money", label: "Bill Status" },
  { href: "/waiting", label: "Waiting on" },
  { href: "/fleet", label: "Fleet" },
  { href: "/brief", label: "Brief" },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return (
    <div className="min-h-screen md:flex text-[16px] md:text-[17px]">
      <aside className="md:w-56 md:min-h-screen md:sticky md:top-0 bg-neutral-900 text-white flex md:flex-col items-center md:items-stretch px-3 md:px-4 py-2 md:py-6 gap-1 md:gap-2 overflow-x-auto">
        <Link href="/" className="font-bold text-lg md:text-xl tracking-tight px-2 md:mb-6 shrink-0">
          <span className="text-orange-500">EBM</span> OS
        </Link>
        {NAV.map((n) => (
          <Link key={n.href} href={n.href} className="block px-3 py-2 md:py-3 rounded-lg hover:bg-neutral-800 text-base md:text-lg font-medium shrink-0">
            {n.label}
          </Link>
        ))}
        <form action={logout} className="md:mt-auto shrink-0">
          <button className="px-3 py-2 md:py-3 text-neutral-400 hover:text-white text-sm md:text-base">Sign out</button>
        </form>
      </aside>
      <main className="flex-1 min-w-0 px-4 md:px-8 py-5 md:py-8">{children}</main>
    </div>
  );
}
