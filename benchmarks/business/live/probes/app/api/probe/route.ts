import type { NextRequest } from "next/server";
import { pingBackend, readProbe } from "@/lib/probe";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const count = Math.min(Number(request.nextUrl.searchParams.get("ping") ?? 0), 20);
  return Response.json({ ...readProbe(), backend: count > 0 ? await pingBackend(count) : null });
}
