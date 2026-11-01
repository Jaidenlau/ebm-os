import { NextResponse, type NextRequest } from "next/server";
import { verify } from "@/lib/crypto";

// Gate: anything except the public paths needs a VALID signed session cookie, checked here on every
// request (proxy runs on Node.js in Next 16, so the signature can be verified). Pages check again.
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/login") || pathname.startsWith("/api/health") || pathname.startsWith("/api/admin") || pathname.startsWith("/privacy")) return NextResponse.next();
  if (verify(req.cookies.get("ebm_session")?.value) !== "earl") {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next|favicon.ico|.*\\.(?:png|svg|ico)).*)"] };
