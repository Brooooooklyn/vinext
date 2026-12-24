type ResponseWithFullyBufferedBodyMetadata = Response & {
  __vinextFullyBufferedBody?: boolean;
};

type BodyData = string | ArrayBuffer | Uint8Array<ArrayBuffer>;

// By body stream, not by response: the data follows the stream to a rebuilt
// response, and a body that was wrapped or replaced has none. Shared across
// module instances, since the server that reads it is not in the app's bundle.
const BODY_DATA_KEY = Symbol.for("vinext.fullyBufferedBodyData");
const bodyDataStore = globalThis as unknown as Record<
  PropertyKey,
  WeakMap<ReadableStream, BodyData> | undefined
>;

/**
 * Keep the data of buffered bodies for `takeFullyBufferedBodyData`. Called by
 * the Node server, the only one that writes a body itself.
 */
export function keepFullyBufferedBodyData(): void {
  bodyDataStore[BODY_DATA_KEY] ??= new WeakMap();
}

/**
 * Mark a response whose body was constructed from a fully in-memory string or
 * byte array, or replayed from a response cache, as opposed to a stream, which
 * could still be producing. With no producer left, no `after()` call can
 * originate from this body.
 *
 * `data` is what the body was constructed from. Leave it out for bytes that
 * anything else could still change.
 */
export function markFullyBufferedBody(response: Response, data?: BodyData): Response {
  (response as ResponseWithFullyBufferedBodyMetadata).__vinextFullyBufferedBody = true;
  if (data !== undefined && response.body) {
    bodyDataStore[BODY_DATA_KEY]?.set(response.body, data);
  }
  return response;
}

/**
 * Whether a body given to a `Response` is complete in memory. An empty one
 * doesn't count: Next.js writes no chunk for it, so it starts no response.
 */
export function isInMemoryBody(
  body: BodyInit | null | undefined,
): body is string | ArrayBuffer | ArrayBufferView<ArrayBuffer> {
  if (typeof body === "string") return body !== "";
  return (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) && body.byteLength > 0;
}

export function isFullyBufferedBody(response: Response): boolean {
  return (response as ResponseWithFullyBufferedBodyMetadata).__vinextFullyBufferedBody === true;
}

export function preserveFullyBufferedBodyMetadata(source: Response, target: Response): Response {
  return isFullyBufferedBody(source) ? markFullyBufferedBody(target) : target;
}

/**
 * Take the data of an unread body, to write it without reading the stream. The
 * body then counts as read, so that a response sent twice fails as before.
 */
export function takeFullyBufferedBodyData(response: Response): BodyData | undefined {
  const { body } = response;
  if (!body || body.locked || response.bodyUsed) return undefined;
  const data = bodyDataStore[BODY_DATA_KEY]?.get(body);
  if (data !== undefined) {
    void body.cancel().catch(() => {
      /* nothing produces this body, so there is nothing to stop */
    });
  }
  return data;
}
