/**
 * The image CDNs unpic recognizes from a URL, copied from its data files
 * (unpic/esm/data/{domains,subdomains,paths}.js) without the name of the CDN.
 * The browser needs them to know whether it needs unpic at all, whose URL
 * formats are 7 KB compressed. tests/image-cdn.test.ts fails when unpic
 * recognizes a CDN that is missing here.
 */
const CDN_HOSTNAMES = [
  "images.ctfassets.net",
  "cdn.builder.io",
  "images.prismic.io",
  "www.datocms-assets.com",
  "cdn.sanity.io",
  "images.unsplash.com",
  "cdn.shopify.com",
  "s7d1.scene7.com",
  "ip.keycdn.com",
  "assets.caisy.io",
  "images.contentstack.io",
  "ucarecdn.com",
  "imagedelivery.net",
  "wsrv.nl",
];

/** Suffixes of the hostname. unpic doesn't ask for a dot before them. */
const CDN_HOSTNAME_SUFFIXES = [
  "imgix.net",
  "wp.com",
  "files.wordpress.com",
  "b-cdn.net",
  "storyblok.com",
  "kc-usercontent.com",
  "cloudinary.com",
  "kxcdn.com",
  "imgeng.in",
  "imagekit.io",
  "cloudimg.io",
  "ucarecdn.com",
  "supabase.co",
  "graphassets.com",
];

/** Prefixes of the pathname, on any host. */
const CDN_PATHS = [
  "/cdn-cgi/image/",
  "/cdn-cgi/imagedelivery/",
  "/_next/image",
  "/_vercel/image",
  "/is/image",
  "/_ipx/",
  "/_image",
  "/.netlify/images",
  "/storage/v1/object/public/",
  "/storage/v1/render/image/public/",
  "/v1/storage/buckets/",
];

/**
 * Whether unpic gives a remote image a srcSet. As unpic does, it matches the
 * hostname of https: URLs only.
 */
export function isImageCdnUrl(src: string): boolean {
  let url: URL;
  try {
    url = new URL(src, "http://n");
  } catch {
    return false;
  }
  return (
    (src.startsWith("https://") &&
      (CDN_HOSTNAMES.includes(url.hostname) ||
        CDN_HOSTNAME_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)))) ||
    CDN_PATHS.some((path) => url.pathname.startsWith(path))
  );
}
