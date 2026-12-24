import { backendUrl } from "@/lib/env";

export const dynamic = "force-dynamic";

/** Only in the hosted copies: passes on the stream of another server, as a proxy to an AI provider does. */
export async function GET(request: Request) {
  const { search } = new URL(request.url);
  const answer = await fetch(`${backendUrl()}/chat${search}`, { cache: "no-store" });
  return new Response(answer.body, {
    status: answer.status,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
  });
}
