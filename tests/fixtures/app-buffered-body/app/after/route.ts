import { after, NextResponse } from "next/server";
import { events } from "./events";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const form = new URL(request.url).searchParams.get("form");
  if (!form) return NextResponse.json(events.splice(0));
  if (form === "callback") {
    after(() => {
      events.push("callback");
    });
  } else if (form === "nested") {
    after(
      Promise.resolve().then(() => {
        after(() => {
          events.push("nested");
        });
      }),
    );
  }
  events.push("handler");
  return NextResponse.json({ form });
}
