import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sign, verify } from "./crypto";

const COOKIE = "ebm_session";

export async function requireSession() {
  const c = await cookies();
  const v = verify(c.get(COOKIE)?.value);
  if (v !== "earl") redirect("/login");
}

export async function createSession() {
  const c = await cookies();
  c.set(COOKIE, sign("earl"), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 90 });
}

export async function clearSession() {
  const c = await cookies();
  c.delete(COOKIE);
}
