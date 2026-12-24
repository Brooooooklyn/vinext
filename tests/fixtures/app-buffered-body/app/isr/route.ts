import { NextResponse } from "next/server";

export const dynamic = "force-static";
export const revalidate = 3600;

let renders = 0;

export function GET() {
  return NextResponse.json({ render: ++renders, pad: "é".repeat(1000) });
}
