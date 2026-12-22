import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, USER_ID_HEADER, verifySession } from "@/lib/auth";

/** Lets signed-in customers through to their account, and sends everybody else to the login page. */
export async function proxy(request: NextRequest) {
  const user = await verifySession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.redirect(new URL("/login", request.url));

  // The page trusts this header, so it always replaces a value that the client sent.
  const headers = new Headers(request.headers);
  headers.set(USER_ID_HEADER, String(user.id));
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/account/:path*"],
};
