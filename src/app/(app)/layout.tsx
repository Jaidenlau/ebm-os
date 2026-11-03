import Link from "next/link";
import { requireSession, clearSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { navCounts } from "@/jobs/counts";
import Nav from "./Nav";
import Timmy from "./Timmy";

async function logout() {
  "use server";
  await clearSession();
  redirect("/login");
}

// Full width, nothing wasted: a narrow menu down the left, the content fills the rest.
// The red number on a menu item is how many things there need him; Timmy sits bottom right on every page.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  const counts = await navCounts().catch(() => ({}));
  return (
    <div className="min-h-screen md:flex text-[16px] md:text-[17px]">
      <aside className="md:w-56 md:min-h-screen md:sticky md:top-0 bg-neutral-900 text-white flex md:flex-col items-center md:items-stretch px-3 md:px-4 py-2 md:py-6 gap-1 md:gap-2 overflow-x-auto">
        <Link href="/" className="font-bold text-lg md:text-xl tracking-tight px-2 md:mb-6 shrink-0">
          <span className="text-orange-500">EBM</span> OS
        </Link>
        <Nav counts={counts} />
        <form action={logout} className="md:mt-auto shrink-0">
          <button className="px-3 py-2 md:py-3 text-neutral-400 hover:text-white text-sm md:text-base">Sign out</button>
        </form>
      </aside>
      <main className="flex-1 min-w-0 px-4 md:px-8 py-5 md:py-8 pb-28">{children}</main>
      <Timmy />
    </div>
  );
}
