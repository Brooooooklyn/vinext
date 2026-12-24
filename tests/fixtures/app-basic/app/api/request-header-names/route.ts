import { headers } from "next/headers";
import type { NextRequest } from "next/server";

/** The request header names a Route Handler sees, on its request and through `headers()`. */
export async function GET(request: NextRequest) {
  return Response.json({
    request: [...request.headers.keys()],
    headers: [...(await headers()).keys()],
    url: request.url,
  });
}
