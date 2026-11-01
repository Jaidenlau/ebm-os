import Link from "next/link";
import { requireSession, clearSession } from "@/lib/session";
import { redirect } from "next/navigation";

async function logout() {
  "use server";
  await clearSession();
  redirect("/login");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 bg-white/90 backdrop-blur border-b border-neutral-200">
        <div className="mx-auto max-w-3xl px-4 h-14 flex items-center justify-between">
          <Link href="/" className="font-semibold tracking-tight">
            <span className="text-orange-600">EBM</span> OS
          </Link>
          <nav className="flex items-center gap-5 text-sm">
            <Link href="/" className="hover:text-orange-600">Inbox</Link>
            <Link href="/brief" className="hover:text-orange-600">Brief</Link>
            <Link href="/calendar" className="hover:text-orange-600">Calendar</Link>
            <Link href="/status" className="hover:text-orange-600">Status</Link>
            <form action={logout}>
              <button className="text-neutral-500 hover:text-neutral-900">Sign out</button>
            </form>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">{children}</main>
    </div>
  );
}
