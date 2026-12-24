import ipaddr from "ipaddr.js";

/**
 * The browser build of vinext loads image-private-ip.browser.ts in place of
 * this module (see plugins/browser-shims.ts). Both must give the same answer
 * for every hostname of a parsed URL, or a remote image would hydrate
 * differently from the server's HTML.
 */

const IPV4_LITERAL_CHARS_RE = /^[0-9a-fA-FxX.]+$/;

/**
 * Determine whether a string is a private (non-routable) IP address.
 * Works for IPv4 and IPv6, including bracketed and IPv4-mapped forms.
 *
 * Uses ipaddr.js with range() !== 'unicast' — the same approach Next.js
 * takes (via packages/next/src/server/is-private-ip.ts). This covers all
 * IETF non-unicast ranges (CGNAT, benchmarking, multicast, reserved,
 * teredo, documentation, discard, NAT64, etc.) without hand-rolling CIDR
 * prefix checks that are easy to get wrong.
 *
 * https://github.com/vercel/next.js/blob/canary/packages/next/src/server/is-private-ip.ts
 */
export function isPrivateIp(ip: string): boolean {
  // Strip IPv6 brackets so ipaddr.js can parse the raw address.
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }

  // Hostnames are the common case. Every IPv4 form ipaddr.js accepts
  // (dotted, decimal, octal, hex) uses only these characters, and IPv6
  // always contains ":". Skip the parse (which throws for hostnames, and
  // exceptions are expensive in the render path) when neither holds.
  if (!ip.includes(":") && !IPV4_LITERAL_CHARS_RE.test(ip)) {
    return false;
  }

  try {
    const parsed = ipaddr.parse(ip);
    // IPv4-mapped addresses are classified as "ipv4Mapped" by ipaddr.js,
    // not "unicast". We must look at the embedded IPv4 address to decide
    // whether it's private (e.g., ::ffff:127.0.0.1) or public.
    if (parsed instanceof ipaddr.IPv6 && parsed.isIPv4MappedAddress()) {
      return parsed.toIPv4Address().range() !== "unicast";
    }
    return parsed.range() !== "unicast";
  } catch {
    // Not a valid IP address (e.g., a domain name) — not private.
    return false;
  }
}
