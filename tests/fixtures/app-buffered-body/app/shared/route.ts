import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const shared = NextResponse.json({ shared: true });

export function GET() {
  return shared;
}
