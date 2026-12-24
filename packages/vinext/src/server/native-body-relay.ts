/**
 * Lets workerd itself send a response body that it received from another
 * server, instead of reading and writing every chunk from JavaScript.
 *
 * vinext observes when a streamed body starts and ends with a JavaScript
 * stream around it (`observeStreamConsumption`). For a body that a Route
 * Handler passes on from `fetch()`, such as a model provider's token stream,
 * that wrapper is most of the request's CPU time. workerd pipes such a body
 * into an `IdentityTransformStream` natively, and the pipe's promise tells when
 * it ended. If a layer has to see the first chunk, as the "start response" span
 * does, JavaScript passes on that one, and the runtime the others.
 *
 * Everything unknown keeps the wrapper: a body that may be a JavaScript stream,
 * a layer that didn't agree, a runtime that isn't workerd or doesn't report
 * that the client left, and a Worker that calls vinext from its own handler.
 */

export type StreamFailure = { error: unknown };

/** An unread stream wrapper that a native pipe can take the place of. */
type NativeRelay = {
  /** Runs the layers' cancel callbacks, as when the consumer cancels. */
  cancel(): void;
  /** Runs the layers' end callbacks, and returns the error the consumer sees. */
  finish(failure?: StreamFailure): StreamFailure | undefined;
  /**
   * Runs the layers' start callbacks. If one throws, it runs the callbacks for
   * that as well, and returns the error the consumer sees.
   */
  start(cancelSource: (error: unknown) => void): StreamFailure | undefined;
  /**
   * Takes the source stream out of the wrapper, which nothing may read from
   * then on. Returns undefined, and changes nothing, when the wrapper was read
   * already or one of its layers needs it. With `needsStart`, `start()` has to
   * be called for the first chunk.
   */
  takeSource(): { needsStart: boolean; source: ReadableStream<Uint8Array> } | undefined;
};

type IdentityTransformStreamConstructor = new () => {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
};

type WorkerdGlobals = {
  Cloudflare?: { compatibilityFlags?: Record<string, boolean | undefined> };
  IdentityTransformStream?: IdentityTransformStreamConstructor;
};

// The RSC and SSR environments each load their own copy of this module, and the
// first one to install the patched fetch marks the bodies for both.
const NATIVE_BODIES_KEY = Symbol.for("vinext.nativeBodyRelay.nativeBodies");
const RELAYS_KEY = Symbol.for("vinext.nativeBodyRelay.relays");
const shared = globalThis as Record<PropertyKey, unknown>;
const nativeBodies = (shared[NATIVE_BODIES_KEY] ??= new WeakSet()) as WeakSet<ReadableStream>;
const relays = (shared[RELAYS_KEY] ??= new WeakMap()) as WeakMap<ReadableStream, NativeRelay>;

// These read the runtime's own state, whatever `url` or `body` property a
// response was given, and call its own methods, whatever a stream was given.
const isWorkerd = "WebSocketPair" in globalThis;
const responseUrl = isWorkerd ? responseProperty("url") : undefined;
const responseBody = isWorkerd ? responseProperty("body") : undefined;
const nativeGetReader = Reflect.get(ReadableStream.prototype, "getReader") as (
  this: ReadableStream<Uint8Array>,
) => ReadableStreamDefaultReader<Uint8Array>;
const nativePipeTo = Reflect.get(
  ReadableStream.prototype,
  "pipeTo",
) as ReadableStream<Uint8Array>["pipeTo"];

/** Its prototype's, or that of a class it extends: workerd has `body` on `Body`. */
function responseProperty(name: "body" | "url"): PropertyDescriptor | undefined {
  let prototype: object | null = Response.prototype;
  while (prototype) {
    const property = Object.getOwnPropertyDescriptor(prototype, name);
    if (property) return property;
    prototype = Object.getPrototypeOf(prototype) as object | null;
  }
  return undefined;
}

/**
 * Remember the body of a response that the runtime's `fetch()` returned.
 *
 * Only workerd's own responses have a URL. One that JavaScript constructed has
 * none, whatever it was constructed from, so a mocked `fetch()`, a cached
 * response and a rebuilt one are left out.
 */
export function markNativeResponseBody(response: Response): void {
  if (!responseUrl?.get || !responseBody?.get) return;
  try {
    if (!responseUrl.get.call(response)) return;
    const body = responseBody.get.call(response) as ReadableStream | null;
    if (body) nativeBodies.add(body);
  } catch {
    // Not a response of the runtime.
  }
}

/**
 * Whether the runtime produces the stream, and reading it as `getReader()` does
 * runs no code of the app.
 */
export function isNativeBody(stream: ReadableStream<Uint8Array>): boolean {
  return nativeBodies.has(stream) && Reflect.get(stream, "getReader") === nativeGetReader;
}

export function registerNativeRelay(wrapper: ReadableStream<Uint8Array>, relay: NativeRelay): void {
  relays.set(wrapper, relay);
}

/**
 * The runtime's identity stream, if it can replace a wrapper.
 *
 * `request.signal` must report that the client left: the runtime tells a pipe
 * only with the next chunk that nothing reads its other end, and the connection
 * to a server that is silent would stay open until then. That needs
 *
 * - `enable_request_signal`, on from compatibility date 2026-11-17,
 * - `spec_compliant_dispatch_exceptions`, on from 2026-09-15: without it, an
 *   `abort` listener of the app that throws keeps later ones from running,
 * - workerd 1.20261014.1 or later. Before that, the signal says nothing when the
 *   runtime notices only as it writes to the client. The runtime names every
 *   compatibility flag it knows, and the next version added the one below.
 *
 * An `IdentityTransformStream` written in JavaScript, as in workerd's TypeScript
 * implementation of streams, saves nothing.
 */
function getIdentityTransformStream(): IdentityTransformStreamConstructor | undefined {
  const { Cloudflare, IdentityTransformStream } = globalThis as WorkerdGlobals;
  const flags = Cloudflare?.compatibilityFlags ?? {};
  return isWorkerd &&
    flags.enable_request_signal === true &&
    flags.spec_compliant_dispatch_exceptions === true &&
    "pipe_to_backward_propagation" in flags &&
    typeof IdentityTransformStream === "function" &&
    Function.prototype.toString.call(IdentityTransformStream).includes("[native code]")
    ? IdentityTransformStream
    : undefined;
}

type WorkerHandler = {
  fetch(request: Request, env?: never, ctx?: never): Promise<Response>;
};

function isPlainHandler(handler: unknown): boolean {
  return (
    typeof handler === "object" &&
    handler !== null &&
    Object.getPrototypeOf(handler) === Object.prototype &&
    typeof Reflect.get(handler, "fetch") === "function"
  );
}

/**
 * Wrap the handler that the runtime itself calls, so that the runtime reads
 * what it returns and `request.signal` is about the reader of the body. A
 * Worker that calls vinext from its own handler may still read the body, in
 * `waitUntil()` for example, after the client left.
 *
 * An adapter's entry may export a class or an instance of one instead of a
 * plain object. The runtime gets those as they are.
 */
export function withNativeBodyRelay<T extends WorkerHandler>(handler: T): T {
  const IdentityTransformStream = getIdentityTransformStream();
  if (!IdentityTransformStream || !isPlainHandler(handler)) return handler;
  return {
    ...handler,
    async fetch(request, env, ctx) {
      return relayNativeBody(
        await handler.fetch(request, env, ctx),
        request,
        IdentityTransformStream,
      );
    },
  };
}

function relayNativeBody(
  response: Response,
  request: Request,
  IdentityTransformStream: IdentityTransformStreamConstructor,
): Response {
  const relay = response.body && relays.get(response.body);
  if (!relay || request.method === "HEAD") return response;
  const { signal } = request;
  if (signal.aborted) return response;
  const taken = relay.takeSource();
  if (!taken) return response;

  const { needsStart, source } = taken;
  const { readable, writable } = new IdentityTransformStream();
  let settled = false;
  let piping = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const onAbort = () => {
    if (settled) return;
    settled = true;
    relay.cancel();
    // The pipe has the signal as well, and cancels the source itself.
    if (!piping) (reader ?? source).cancel(signal.reason).catch(() => {});
  };
  const settle = (failure?: StreamFailure) => {
    if (settled) return;
    settled = true;
    signal.removeEventListener("abort", onAbort);
    // As with the wrapper, the callbacks run before the consumer sees the end.
    const result = relay.finish(failure);
    // Rejects when the consumer is gone, which leaves nobody to tell.
    (result ? writable.abort(result.error) : writable.close()).catch(() => {});
  };
  /** Returns false if the body ended with it. */
  const sendFirstChunk = async (): Promise<boolean> => {
    reader = nativeGetReader.call(source);
    const { done, value } = await reader.read();
    if (done || settled) return false;
    reader.releaseLock();
    reader = undefined;
    const failure = relay.start((error) => void source.cancel(error).catch(() => {}));
    if (failure) {
      settled = true;
      signal.removeEventListener("abort", onAbort);
      writable.abort(failure.error).catch(() => {});
      return false;
    }
    const writer = writable.getWriter();
    try {
      await writer.write(value);
    } catch {
      // The consumer is gone.
      onAbort();
      return false;
    }
    writer.releaseLock();
    return !settled;
  };
  const send = async () => {
    if (needsStart && !(await sendFirstChunk())) return;
    piping = true;
    await nativePipeTo.call(source, writable, { preventAbort: true, preventClose: true, signal });
  };
  signal.addEventListener("abort", onAbort);
  // The pipe isn't passed to `waitUntil()`, which would end it 30 seconds after
  // the client left. The runtime keeps the request open while it sends the body.
  send().then(
    () => settle(),
    (error: unknown) => settle({ error }),
  );
  return new Response(readable, response as ResponseInit);
}
