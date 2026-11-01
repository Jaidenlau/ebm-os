import { NextResponse, type NextRequest } from "next/server";

// Simple gate: anything except /login needs the session cookie.
// The cookie's signature is checked in the server layout (needs node crypto).
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/login") || pathname.startsWith("/api/health") || pathname.startsWith("/api/admin") || pathname.startsWith("/privacy")) return NextResponse.next();
  if (!req.cookies.get("ebm_session")?.value) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next|favicon.ico|.*\\.(?:png|svg|ico)).*)"] };
