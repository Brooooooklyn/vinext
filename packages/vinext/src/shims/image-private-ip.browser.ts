/**
 * `isPrivateIp` for the browser, without ipaddr.js, which is ten times the size.
 *
 * It protects nothing here. A visitor's browser can request any address, and
 * next/image has no request of its own to protect: Next.js checks the address
 * only in its server's image optimizer. The browser needs it because the image
 * component renders nothing for a remote image that vinext blocks, and has to
 * hydrate and render on the client what the server rendered.
 *
 * tests/image-config.test.ts compares it with the server's version.
 */

/** Every block ipaddr.js gives a range other than "unicast". */
const PRIVATE_BLOCKS =
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 " +
  "192.0.0.0/24 192.0.2.0/24 192.31.196.0/24 192.52.193.0/24 192.88.99.0/24 192.168.0.0/16 " +
  "192.175.48.0/24 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/3 " +
  "::/127 ::ffff:0:0:0/96 64:ff9b::/96 64:ff9b:1::/48 100::/64 2001::/23 2001:db8::/32 " +
  "2002::/16 2620:4f:8000::/48 3fff::/20 5f00::/16 fc00::/7 fe80::/9 ff00::/8";

/** An address as a string of 32 or 128 binary digits. */
function toBits(address: string): string {
  const isIPv4 = !address.includes(":");
  const [start, end] = address
    .split("::")
    .map((part) => (part ? part.split(isIPv4 ? "." : ":") : []));
  const zeros = end ? Array<string>(8 - start.length - end.length).fill("0") : [];
  return [...start, ...zeros, ...(end ?? [])]
    .map((part) =>
      parseInt(part, isIPv4 ? 10 : 16)
        .toString(2)
        .padStart(isIPv4 ? 8 : 16, "0"),
    )
    .join("");
}

/**
 * @param hostname The `hostname` of a URL. The URL parser has turned every
 *   form of an IPv4 address into four decimal numbers, and an IPv6 address into
 *   lower-case groups in brackets, so no other form needs reading.
 */
export function isPrivateIp(hostname: string): boolean {
  if (!/^(?:(?:\d+\.){3}\d+|\[.+\])$/.test(hostname)) return false;
  let address = toBits(hostname.replace(/[[\]]/g, ""));
  // An IPv4 address written as IPv6 (::ffff:0:0/96) is what the IPv4 address is.
  if (/^0{80}1{16}/.test(address)) address = address.slice(96);
  return PRIVATE_BLOCKS.split(" ").some((block) => {
    const [network, length] = block.split("/");
    const bits = toBits(network);
    return bits.length === address.length && address.startsWith(bits.slice(0, Number(length)));
  });
}
