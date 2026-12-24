/**
 * HTTP methods the Fetch standard forbids: `new Request(url, { method })`
 * throws for them, so a Fetch-based server can't represent such a request.
 * Next.js answers them with 405 before it constructs a NextRequest.
 *
 * @see https://fetch.spec.whatwg.org/#forbidden-method
 * @see https://github.com/vercel/next.js/pull/102709
 */
// Node can't build a Request with a forbidden method, so its boundaries carry
// the request under a stand-in extension method instead: routing and
// middleware treat it as any extension method, route handler dispatch answers
// it with 405, and Pages code gets the real method back. Node's and workerd's
// HTTP parsers reject unknown methods, so a client can't send a stand-in.
const FETCH_FORBIDDEN_STAND_INS = new Map([
  ["TRACE", "VINEXT-FORBIDDEN-TRACE"],
  ["TRACK", "VINEXT-FORBIDDEN-TRACK"],
  ["CONNECT", "VINEXT-FORBIDDEN-CONNECT"],
]);
// Marked pure so the browser, which bundles config-matchers.ts and through it
// this module, drops it.
const FETCH_FORBIDDEN_ORIGINALS = /* @__PURE__ */ new Map(
  /* @__PURE__ */ Array.from(FETCH_FORBIDDEN_STAND_INS, ([method, standIn]) => [standIn, method]),
);

export function isFetchForbiddenMethod(method: string | undefined): boolean {
  const normalized = method?.toUpperCase();
  if (normalized === undefined) return false;
  return FETCH_FORBIDDEN_STAND_INS.has(normalized) || FETCH_FORBIDDEN_ORIGINALS.has(normalized);
}

/**
 * Whether a Fetch Request carries a stand-in, so the real method can't be
 * sent on with fetch() or handed to Fetch-based user code.
 */
export function isFetchForbiddenStandIn(method: string): boolean {
  return FETCH_FORBIDDEN_ORIGINALS.has(method);
}

/** The method to build a Fetch Request with for an incoming Node request. */
export function toFetchRequestMethod(method: string | undefined): string | undefined {
  return FETCH_FORBIDDEN_STAND_INS.get(method?.toUpperCase() ?? "") ?? method;
}

/** The request's real method, for code that sees it as Node does (Pages). */
export function fromFetchRequestMethod(method: string): string {
  return FETCH_FORBIDDEN_ORIGINALS.get(method) ?? method;
}
