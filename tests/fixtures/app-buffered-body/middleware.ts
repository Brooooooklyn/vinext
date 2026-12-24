import { after, type NextFetchEvent, type NextRequest, NextResponse } from "next/server";
import { events } from "./app/after/events";

export function middleware(request: NextRequest, event: NextFetchEvent) {
  if (request.nextUrl.pathname === "/after") {
    if (request.nextUrl.searchParams.get("form") === "waitUntil") {
      // Still at work when the route's response, which has no after(), is sent.
      event.waitUntil(
        new Promise((resolve) => setTimeout(resolve, 50)).then(() => {
          after(() => {
            events.push("waitUntil");
          });
        }),
      );
    }
    return;
  }
  const response = NextResponse.next({ headers: { "x-added-by-middleware": "1" } });
  response.cookies.set("mw", "1");
  return response;
}

export const config = { matcher: ["/session", "/after", "/api/json"] };
