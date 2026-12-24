import { pathnameGlobToRegex } from "../server/image-local-patterns.js";

/**
 * Image remote pattern validation.
 *
 * Validates remote image URLs against the `images.remotePatterns` and
 * `images.domains` config from next.config.js. This prevents SSRF and
 * open-redirect attacks by blocking URLs that don't match any configured
 * pattern.
 *
 * Globs are read like Next.js's picomatch calls, `makeRe(hostname)` and
 * `makeRe(pathname ?? "**", { dot: true })`; protocol, port, and search are
 * matched exactly when specified.
 */

export type RemotePattern = {
  protocol?: string;
  hostname: string;
  port?: string;
  pathname?: string;
  search?: string;
};

/**
 * Match a hostname against a hostname glob, reading `*` and `**` like Next.js's
 * picomatch with its default options (`makeRe(hostname)`). Only `/` separates
 * segments there, and a hostname has none, so:
 *   - any `*` run, `**` included, matches zero or more characters, dots
 *     included (`*.example.com` matches `a.b.example.com`);
 *   - a pattern starting with `*` doesn't match a hostname starting with `.`.
 * Other picomatch syntax (braces, `?`, classes) is matched literally.
 *
 * picomatch compiles `.*` and `*.*` through its fast paths
 * (`parse.fastpaths`), where the final `*` must match at least one character:
 * `*.*` doesn't match `example.` and `.*` doesn't match `.`.
 *
 * With `*` as the only wildcard, no regex is needed: the literals between the
 * runs must appear in order, the first at the start and the last at the end,
 * and taking each middle one at its leftmost position is enough.
 */
function matchHostnameGlob(pattern: string, hostname: string): boolean {
  const literals = pattern.split(/\*+/);
  if (literals.length === 1) return hostname === pattern;
  const first = literals[0];
  const last = literals[literals.length - 1];
  if (first === "" && hostname.startsWith(".")) return false;
  if (hostname.length < first.length + last.length) return false;
  if (!hostname.startsWith(first) || !hostname.endsWith(last)) return false;
  let position = first.length;
  const end = hostname.length - last.length;
  for (let i = 1; i < literals.length - 1; i++) {
    const found = hostname.indexOf(literals[i], position);
    if (found === -1 || found + literals[i].length > end) return false;
    position = found + literals[i].length;
  }
  // The fast paths' final `*` needs a character between the last middle
  // literal (taken leftmost) and the end.
  if ((pattern === ".*" || pattern === "*.*") && position >= end) return false;
  return true;
}

/**
 * Check whether a URL matches a single remote pattern.
 * Follows the same semantics as Next.js's matchRemotePattern().
 */
export function matchRemotePattern(pattern: RemotePattern, url: URL): boolean {
  // Protocol check (strip trailing colon for comparison)
  if (pattern.protocol !== undefined) {
    if (pattern.protocol.replace(/:$/, "") !== url.protocol.replace(/:$/, "")) {
      return false;
    }
  }

  // Port check
  if (pattern.port !== undefined) {
    if (pattern.port !== url.port) {
      return false;
    }
  }

  // Hostname check (required field)
  if (pattern.hostname === undefined) {
    throw new Error(`Pattern should define hostname but found\n${JSON.stringify(pattern)}`);
  }
  if (!matchHostnameGlob(pattern.hostname, url.hostname)) {
    return false;
  }

  // Search/query string check
  if (pattern.search !== undefined) {
    if (pattern.search !== url.search) {
      return false;
    }
  }

  // Pathname check — defaults to ** (match everything) if not specified
  if (!pathnameGlobToRegex(pattern.pathname ?? "**").test(url.pathname)) {
    return false;
  }

  return true;
}

/**
 * Check whether a URL matches any configured remote pattern or legacy domain.
 */
export function hasRemoteMatch(
  domains: string[],
  remotePatterns: RemotePattern[],
  url: URL,
): boolean {
  return (
    domains.some((domain) => url.hostname === domain) ||
    remotePatterns.some((p) => matchRemotePattern(p, url))
  );
}
