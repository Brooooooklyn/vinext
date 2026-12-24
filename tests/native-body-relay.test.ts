/**
 * The unit tests run on Node with stand-ins for what vinext reads from workerd.
 * Node's `fetch()` stands in for the runtime's: its responses have a URL, and a
 * constructed `Response` has none. tests/native-body-relay-worker.test.ts runs
 * the same code on workerd.
 */
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

type RelayModule = typeof import("../packages/vinext/src/server/native-body-relay.js");
type StreamModule = typeof import("../packages/vinext/src/server/defer-until-stream-consumed.js");

// Bound, so its source text is that of a native function, as in workerd.
const NativeIdentityTransformStream = function () {
  return new TransformStream();
}.bind(undefined);

let upstream: http.Server;
let upstreamUrl = "";

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const { pathname } = new URL(req.url!, "http://upstream");
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.flushHeaders();
    if (pathname === "/empty") return void res.end();
    if (pathname === "/headers") return;
    res.write("a");
    if (pathname.startsWith("/silent")) return;
    setTimeout(() => (pathname === "/broken" ? res.destroy() : res.end("b")), 20);
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

let relay: RelayModule;
let streams: StreamModule;

const compatibilityFlags = {
  enable_request_signal: true,
  // Known to the runtime, whether it is on or off.
  pipe_to_backward_propagation: false,
  spec_compliant_dispatch_exceptions: true,
};

async function loadModules(globals: Record<string, unknown> = {}): Promise<void> {
  const workerd: Record<string, unknown> = {
    Cloudflare: { compatibilityFlags },
    IdentityTransformStream: NativeIdentityTransformStream,
    WebSocketPair: class {},
    ...globals,
  };
  for (const [name, value] of Object.entries(workerd)) {
    if (value !== undefined) vi.stubGlobal(name, value);
  }
  vi.resetModules();
  relay = await import("../packages/vinext/src/server/native-body-relay.js");
  streams = await import("../packages/vinext/src/server/defer-until-stream-consumed.js");
}

beforeEach(() => loadModules());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function fetchUpstream(pathname = "/"): Promise<Response> {
  const response = await fetch(upstreamUrl + pathname);
  relay.markNativeResponseBody(response);
  return response;
}

/** Returns a response from the handler that the Worker exports. */
function handle(response: Response, request = new Request("http://localhost/")): Promise<Response> {
  const handler = { fetch: async (_request: Request) => response };
  return relay.withNativeBodyRelay(handler).fetch(request);
}

/** Sends a body through the wrapper and the Worker's handler. */
async function respond(
  body: ReadableStream<Uint8Array>,
  options: {
    canRelayNatively?: () => boolean | "after-first-chunk";
    onStart?: () => void;
    onWrapped?: (wrapped: Response) => Response;
    request?: Request;
  } = { canRelayNatively: () => true },
) {
  const events: string[] = [];
  const wrapped = new Response(
    streams.observeStreamConsumption(body, {
      onStart() {
        events.push("start");
        options.onStart?.();
      },
      onFlush: () => void events.push("flush"),
      onError: (error) => void events.push(`error ${error instanceof Error}`),
      onCancel: () => void events.push("cancel"),
      canRelayNatively: options.canRelayNatively,
    }),
    { status: 201, headers: { "x-test": "1" } },
  );
  const inner = options.onWrapped?.(wrapped) ?? wrapped;
  const response = await handle(inner, options.request);
  return { events, relayed: response !== inner, response };
}

describe("relaying a native body", () => {
  it("replaces the wrapper and keeps its end callbacks", async () => {
    const { events, relayed, response } = await respond((await fetchUpstream()).body!);
    expect(relayed).toBe(true);
    expect(response.status).toBe(201);
    expect(response.headers.get("x-test")).toBe("1");
    expect(events).toEqual([]);

    const reader = response.body!.getReader();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      expect(events).toEqual([]);
      text += new TextDecoder().decode(value);
    }
    expect(text).toBe("ab");
    expect(events).toEqual(["flush"]);
  });

  it("doesn't call a pipeTo() that the app gave the body", async () => {
    const body = (await fetchUpstream()).body!;
    const pipeTo = vi.fn(async () => {});
    Object.defineProperty(body, "pipeTo", { value: pipeTo });
    const { events, relayed, response } = await respond(body);
    expect(relayed).toBe(true);
    expect(await response.text()).toBe("ab");
    expect(events).toEqual(["flush"]);
    expect(pipeTo).not.toHaveBeenCalled();
  });

  it("breaks the body when the upstream connection breaks", async () => {
    const { events, relayed, response } = await respond((await fetchUpstream("/broken")).body!);
    expect(relayed).toBe(true);
    await expect(response.text()).rejects.toThrow();
    expect(events).toEqual(["error true", "flush"]);
  });

  it("breaks the body when an end callback throws", async () => {
    const wrapped = streams.observeStreamConsumption((await fetchUpstream()).body!, {
      onFlush() {
        throw new Error("flush failed");
      },
      canRelayNatively: () => true,
    });
    const response = await handle(new Response(wrapped));
    expect(response.body).not.toBe(wrapped);
    await expect(response.text()).rejects.toThrow("flush failed");
  });

  it("runs the cancel callbacks at once when the client leaves", async () => {
    const client = new AbortController();
    const { events, relayed, response } = await respond((await fetchUpstream("/silent")).body!, {
      canRelayNatively: () => true,
      request: new Request("http://localhost/", { signal: client.signal }),
    });
    expect(relayed).toBe(true);
    await response.body!.getReader().read();

    client.abort();
    expect(events).toEqual(["cancel", "flush"]);
    // The pipe ends as well, and runs none again.
    upstream.closeAllConnections();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual(["cancel", "flush"]);
  });

  it("runs the callbacks of every layer in the context that added it", async () => {
    const { AsyncLocalStorage } = await import("node:async_hooks");
    const storage = new AsyncLocalStorage<string>();
    const events: string[] = [];
    let body: ReadableStream<Uint8Array> = (await fetchUpstream()).body!;
    for (const name of ["inner", "outer"]) {
      body = storage.run(name, () =>
        streams.observeStreamConsumption(body, {
          onFlush: () => void events.push(`${name} ${storage.getStore()}`),
          canRelayNatively: () => storage.getStore() === name,
        }),
      );
    }
    const response = await handle(new Response(body));
    expect(response.body).not.toBe(body);
    await response.text();
    expect(events).toEqual(["inner inner", "outer outer"]);
  });
});

describe("relaying a native body after its first chunk", () => {
  const canRelayNatively = () => "after-first-chunk" as const;

  it("runs the start callbacks before the consumer sees the chunk", async () => {
    const { events, relayed, response } = await respond((await fetchUpstream()).body!, {
      canRelayNatively,
    });
    expect(relayed).toBe(true);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("a");
    expect(events).toEqual(["start"]);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("b");
    expect((await reader.read()).done).toBe(true);
    expect(events).toEqual(["start", "flush"]);
  });

  it("does so if only one of the layers needs it", async () => {
    const events: string[] = [];
    let body: ReadableStream<Uint8Array> = (await fetchUpstream()).body!;
    for (const answer of [true, "after-first-chunk", true] as const) {
      body = streams.observeStreamConsumption(body, {
        onStart: () => void events.push(`start ${answer}`),
        onFlush: () => void events.push(`flush ${answer}`),
        canRelayNatively: () => answer,
      });
    }
    const response = await handle(new Response(body));
    expect(response.body).not.toBe(body);
    expect(await response.text()).toBe("ab");
    expect(events).toEqual([
      "start true",
      "start after-first-chunk",
      "start true",
      "flush true",
      "flush after-first-chunk",
      "flush true",
    ]);
  });

  it("runs no start callback for an empty body", async () => {
    const { events, relayed, response } = await respond((await fetchUpstream("/empty")).body!, {
      canRelayNatively,
    });
    expect(relayed).toBe(true);
    expect(await response.text()).toBe("");
    expect(events).toEqual(["flush"]);
  });

  it("breaks the body when the upstream connection breaks", async () => {
    const { events, response } = await respond((await fetchUpstream("/broken")).body!, {
      canRelayNatively,
    });
    await expect(response.text()).rejects.toThrow();
    expect(events).toEqual(["start", "error true", "flush"]);
  });

  it("breaks the body when a start callback throws", async () => {
    const { events, response } = await respond((await fetchUpstream("/silent")).body!, {
      canRelayNatively,
      onStart() {
        throw new Error("start failed");
      },
    });
    await expect(response.text()).rejects.toThrow("start failed");
    expect(events).toEqual(["start", "error true", "flush"]);
  });

  it.each(["/headers", "/silent"])(
    "runs the cancel callbacks when the client leaves (%s)",
    async (pathname) => {
      const client = new AbortController();
      const { events, response } = await respond((await fetchUpstream(pathname)).body!, {
        canRelayNatively,
        request: new Request("http://localhost/", { signal: client.signal }),
      });
      const isSilent = pathname === "/silent";
      if (isSilent) await response.body!.getReader().read();
      const started = isSilent ? ["start"] : [];
      expect(events).toEqual(started);
      client.abort();
      expect(events).toEqual([...started, "cancel", "flush"]);
      // Its end runs none again.
      upstream.closeAllConnections();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toEqual([...started, "cancel", "flush"]);
    },
  );

  it("runs the cancel callbacks when nothing takes the first chunk", async () => {
    const { events, response } = await respond((await fetchUpstream("/silent")).body!, {
      canRelayNatively,
    });
    await response.body!.cancel();
    await vi.waitFor(() => expect(events).toEqual(["start", "cancel", "flush"]));
  });
});

describe("keeping the wrapper", () => {
  it("leaves a Worker's class or an instance of one as it is", () => {
    class Entrypoint {
      async fetch() {
        return new Response();
      }
    }
    for (const handler of [Entrypoint, new Entrypoint(), {}, undefined]) {
      expect(relay.withNativeBodyRelay(handler as never)).toBe(handler);
    }
    const queue = () => {};
    const plain = { fetch: async () => new Response(), queue };
    expect(relay.withNativeBodyRelay(plain)).not.toBe(plain);
    expect(relay.withNativeBodyRelay(plain).queue).toBe(queue);
  });

  async function expectWrapper(
    body: ReadableStream<Uint8Array>,
    options?: Parameters<typeof respond>[1],
  ): Promise<void> {
    const { events, relayed, response } = await respond(body, options);
    expect(relayed).toBe(false);
    if (response.bodyUsed || response.body!.locked) return;
    await response.text();
    expect(events).toEqual(["start", "flush"]);
  }

  it.each([undefined, "bytes"] as const)("for a JavaScript stream (type %s)", async (type) => {
    const source = {
      type,
      start(controller: ReadableStreamDefaultController<Uint8Array>) {
        controller.enqueue(new TextEncoder().encode("a"));
        controller.close();
      },
    };
    const response = new Response(new ReadableStream(source as UnderlyingDefaultSource));
    relay.markNativeResponseBody(response);
    await expectWrapper(response.body!);

    // Neither a `url` property nor the response it was made from counts.
    const rebuilt = new Response(
      new ReadableStream(source as UnderlyingDefaultSource),
      await fetchUpstream(),
    );
    Object.defineProperty(rebuilt, "url", { value: upstreamUrl });
    relay.markNativeResponseBody(rebuilt);
    await expectWrapper(rebuilt.body!);
  });

  it("for a JavaScript stream that the app put on a fetch() response", async () => {
    const response = await fetch(upstreamUrl);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("a"));
        controller.close();
      },
    });
    Object.defineProperty(response, "body", { value: body });
    relay.markNativeResponseBody(response);
    await expectWrapper(response.body!);
  });

  it("for a branch of a teed body", async () => {
    const [branch] = (await fetchUpstream()).body!.tee();
    await expectWrapper(branch);
  });

  it("for a body whose reader the app replaced", async () => {
    const { body } = await fetchUpstream();
    const getReader = body!.getReader.bind(body);
    Object.defineProperty(body, "getReader", { value: getReader });
    await expectWrapper(body!);
  });

  it("when a layer doesn't allow the relay", async () => {
    await expectWrapper((await fetchUpstream()).body!, {});
    await expectWrapper((await fetchUpstream()).body!, { canRelayNatively: () => false });
  });

  it("when something reads or replaces the wrapper first", async () => {
    await expectWrapper((await fetchUpstream()).body!, {
      canRelayNatively: () => true,
      onWrapped: (wrapped) => new Response(wrapped.body!.tee()[0]),
    });
    await expectWrapper((await fetchUpstream()).body!, {
      canRelayNatively: () => true,
      onWrapped(wrapped) {
        wrapped.body!.getReader();
        return wrapped;
      },
    });
  });

  it("for a HEAD request, and for a client that left already", async () => {
    await expectWrapper((await fetchUpstream()).body!, {
      canRelayNatively: () => true,
      request: new Request("http://localhost/", { method: "HEAD" }),
    });
    await expectWrapper((await fetchUpstream()).body!, {
      canRelayNatively: () => true,
      request: new Request("http://localhost/", { signal: AbortSignal.abort() }),
    });
  });

  it.each([
    ["Node.js", { WebSocketPair: undefined }],
    ["a runtime without compatibility flags", { Cloudflare: undefined }],
    [
      "a Worker without request.signal",
      {
        Cloudflare: { compatibilityFlags: { ...compatibilityFlags, enable_request_signal: false } },
      },
    ],
    [
      "a Worker in which a listener that throws ends the dispatch",
      {
        Cloudflare: {
          compatibilityFlags: { ...compatibilityFlags, spec_compliant_dispatch_exceptions: false },
        },
      },
    ],
    [
      "a runtime whose request.signal misses failed writes",
      {
        Cloudflare: {
          compatibilityFlags: {
            enable_request_signal: true,
            spec_compliant_dispatch_exceptions: true,
          },
        },
      },
    ],
    ["a runtime without IdentityTransformStream", { IdentityTransformStream: undefined }],
    [
      "a runtime with streams written in JavaScript",
      { IdentityTransformStream: class extends TransformStream {} },
    ],
  ])("on %s", async (_name, globals) => {
    vi.unstubAllGlobals();
    await loadModules(globals);
    const handler = { fetch: async () => new Response("a") };
    expect(relay.withNativeBodyRelay(handler)).toBe(handler);
  });
});

describe("the layers that vinext adds", () => {
  it("allow the relay until after() work is registered", async () => {
    const context = await import("../packages/vinext/src/shims/unified-request-context.js");
    const send = async (register: boolean) => {
      const ctx = context.createRequestContext({});
      const wrapped = context.closeAfterResponseWithBody(await fetchUpstream(), ctx);
      const ran: string[] = [];
      const callback = () => void ran.push(`after, closed ${ctx.afterContext.responseClosed}`);
      const runAfter = () =>
        context.runWithRequestContext(ctx, async () => {
          const { after } = await import("../packages/vinext/src/shims/server.js");
          after(callback);
        });
      if (register) await runAfter();
      const response = await handle(wrapped);
      // Registered while the body is sent, it waits for the end as well.
      if (!register) await runAfter();
      expect(ran).toEqual([]);
      await response.text();
      await vi.waitFor(() => expect(ran).toEqual(["after, closed true"]));
      return response !== wrapped;
    };
    expect(await send(false)).toBe(true);
    expect(await send(true)).toBe(false);
  });

  it("ask OpenTelemetry once the app registered a provider", async () => {
    const { openTelemetryTracingIntegration } =
      await import("../packages/vinext/src/server/opentelemetry-tracing.js");
    const requireFromSentry = createRequire(import.meta.resolve("@sentry/nextjs/package.json"));
    const { trace } = requireFromSentry("@opentelemetry/api") as {
      trace: { disable(): void; setGlobalTracerProvider(provider: object): boolean };
    };
    trace.disable();
    expect(openTelemetryTracingIntegration.isRecording?.()).toBe(false);
    try {
      expect(trace.setGlobalTracerProvider({ getTracer: () => ({}) })).toBe(true);
      expect(openTelemetryTracingIntegration.isRecording?.()).toBe(true);
    } finally {
      trace.disable();
    }
  });

  it("tell a span that may be recorded from one that is not", async () => {
    const { createFrameworkTracer } =
      await import("../packages/vinext/src/server/framework-tracer.js");
    const { createWorkersTracingIntegration } =
      await import("../packages/vinext/src/server/workers-tracing.js");
    const mayRecord = (span: { isTraced: boolean } | undefined, hasGetActiveSpan = true) =>
      createFrameworkTracer([
        createWorkersTracingIntegration({
          enterSpan: () => {
            throw new Error("not entered");
          },
          ...(hasGetActiveSpan && {
            getActiveSpan: () => span && { ...span, setAttribute() {} },
          }),
        }),
      ]).isRecording();
    expect(mayRecord({ isTraced: false })).toBe(false);
    expect(mayRecord({ isTraced: true })).toBe(true);
    // Unknown counts as recording.
    expect(mayRecord(undefined)).toBe(true);
    expect(mayRecord({ isTraced: false }, false)).toBe(true);
    const enterSpan = <T>(_descriptor: unknown, callback: (span: never) => T) =>
      callback({} as never);
    expect(createFrameworkTracer([{ id: "other", enterSpan }]).isRecording()).toBe(true);
    expect(createFrameworkTracer([]).isRecording()).toBe(false);
  });
});
