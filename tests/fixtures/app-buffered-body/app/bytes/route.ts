import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Reuses its array as soon as it has returned the response. */
export function GET() {
  const bytes = new Uint8Array(3000).fill(97);
  const response = new NextResponse(bytes, { headers: { "content-type": "text/plain" } });
  bytes.fill(98);
  setTimeout(() => bytes.fill(99), 0);
  return response;
}
