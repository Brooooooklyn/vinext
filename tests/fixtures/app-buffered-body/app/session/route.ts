import { cookies, draftMode } from "next/headers";
import { NextResponse } from "next/server";

export async function GET() {
  (await draftMode()).enable();
  (await cookies()).set("jar", "1");
  const response = NextResponse.json({ ok: true });
  response.cookies.set("own", "2");
  response.headers.append("set-cookie", "raw=3; Path=/");
  return response;
}
