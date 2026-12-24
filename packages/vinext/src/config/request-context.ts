import { parseCookieHeader } from "../utils/parse-cookie.js";

/** Request context needed for evaluating has/missing conditions. */
export type RequestContext = {
  readonly headers: Headers;
  readonly cookies: Record<string, string>;
  readonly query: URLSearchParams;
  readonly host: string;
};

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  return parseCookieHeader(cookieHeader);
}

export function normalizeHost(hostHeader: string | null, fallbackHostname: string): string {
  const host = hostHeader ?? fallbackHostname;
  return host.split(":", 1)[0].toLowerCase();
}

/**
 * Build a lazily parsed request context from a Web Request. `url` is the
 * request's URL if the caller has already parsed it, and must not change after.
 */
export function requestContextFromRequest(
  request: Request,
  url = new URL(request.url),
): RequestContext {
  let cookies: Record<string, string> | undefined;
  let query: URLSearchParams | undefined;
  return {
    headers: request.headers,
    get cookies() {
      return (cookies ??= parseCookies(request.headers.get("cookie")));
    },
    get query() {
      return (query ??= url.searchParams);
    },
    host: normalizeHost(request.headers.get("host"), url.hostname),
  };
}
