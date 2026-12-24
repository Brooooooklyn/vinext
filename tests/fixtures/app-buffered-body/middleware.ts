import { NextResponse } from "next/server";

export function middleware() {
  const response = NextResponse.next({ headers: { "x-added-by-middleware": "1" } });
  response.cookies.set("mw", "1");
  return response;
}

export const config = { matcher: ["/api/json"] };
