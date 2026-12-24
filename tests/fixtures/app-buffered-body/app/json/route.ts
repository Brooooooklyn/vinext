import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const size = Number(new URL(request.url).searchParams.get("size") ?? 10);
  return NextResponse.json({ é: "x".repeat(size) });
}
