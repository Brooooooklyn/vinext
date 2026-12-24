import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

const TOKEN_INTERVAL_MS = 20;
const MAX_TOKENS = 2000;

const REPLY =
  "Thanks for the question. The Trailblazer runs true to size, so order the size that you " +
  "normally wear. If you plan to use it with thick socks, take half a size more. It ships today " +
  "if you order before 4 pm, and you can return it for free within 60 days if it does not fit. ";
const TOKENS = REPLY.match(/\S+\s*/g) ?? [];

/** A model's answer, token by token, in the format of the chat completion APIs. */
export function GET(request: NextRequest) {
  const requested = Number.parseInt(request.nextUrl.searchParams.get("tokens") ?? "50", 10);
  const count = Math.min(Math.max(Number.isNaN(requested) ? 50 : requested, 1), MAX_TOKENS);
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let sent = 0;
      timer = setInterval(() => {
        const chunk = {
          id,
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: { content: TOKENS[sent % TOKENS.length] },
              finish_reason: sent === count - 1 ? "stop" : null,
            },
          ],
        };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        if (++sent === count) {
          clearInterval(timer);
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        }
      }, TOKEN_INTERVAL_MS);
    },
    cancel() {
      clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
