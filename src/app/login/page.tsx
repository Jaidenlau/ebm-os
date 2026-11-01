import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { createSession } from "@/lib/session";
import { timingSafeEqual } from "node:crypto";

async function login(formData: FormData) {
  "use server";
  const pw = String(formData.get("password") ?? "");
  const a = Buffer.from(pw);
  const b = Buffer.from(env.appPassword);
  if (a.length === b.length && timingSafeEqual(a, b)) {
    await createSession();
    redirect(String(formData.get("next") || "/"));
  }
  redirect("/login?error=1");
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const sp = await searchParams;
  return (
    <main className="min-h-screen flex items-center justify-center bg-neutral-50 p-6">
      <form action={login} className="w-full max-w-sm bg-white rounded-2xl shadow-sm border border-neutral-200 p-8 space-y-5">
        <div>
          <div className="text-xs font-semibold tracking-widest text-orange-600">EBM</div>
          <h1 className="text-2xl font-semibold text-neutral-900">Sign in</h1>
        </div>
        <input type="hidden" name="next" value={sp.next ?? "/"} />
        <input
          name="password"
          type="password"
          autoFocus
          placeholder="Password"
          className="w-full rounded-lg border border-neutral-300 px-3 py-2.5 text-base outline-none focus:border-orange-500"
        />
        {sp.error && <p className="text-sm text-red-600">Wrong password.</p>}
        <button className="w-full rounded-lg bg-neutral-900 text-white py-2.5 font-medium hover:bg-neutral-800">Continue</button>
      </form>
    </main>
  );
}
