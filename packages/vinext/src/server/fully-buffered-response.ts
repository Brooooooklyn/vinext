type ResponseWithFullyBufferedBodyMetadata = Response & {
  __vinextFullyBufferedBody?: boolean;
};

/**
 * Mark a response whose body was constructed from a fully in-memory string or
 * byte array, or replayed from a response cache, as opposed to a stream, which
 * could still be producing. With no producer left, no `after()` call can
 * originate from this body.
 */
export function markFullyBufferedBody(response: Response): Response {
  (response as ResponseWithFullyBufferedBodyMetadata).__vinextFullyBufferedBody = true;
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
