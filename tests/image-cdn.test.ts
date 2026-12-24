/**
 * Remote images on an image CDN that unpic has a URL format for.
 *
 * unpic gives them a srcSet, of which the browser loads one. So vinext has to
 * know which URLs unpic recognizes, to preload the right image.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vite-plus/test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isImageCdnUrl } from "../packages/vinext/src/shims/image-cdn-url.js";
import Image from "../packages/vinext/src/shims/image.js";

const vinextPackage = new URL("../packages/vinext/package.json", import.meta.url).pathname;
// unpic is a dependency of vinext's dependency @unpic/react.
const unpicPath = ["@unpic/react", "@unpic/core", "unpic/detect"].reduce(
  (from, id) => createRequire(from).resolve(id),
  vinextPackage,
);
const requireUnpic = createRequire(unpicPath);
const { getProviderForUrl } = requireUnpic(unpicPath) as {
  getProviderForUrl: (url: string) => string | false;
};
const readTable = (name: string) =>
  Object.keys((requireUnpic(`../data/${name}.js`) as { default: Record<string, string> }).default);

const DOMAINS = readTable("domains");
const SUBDOMAINS = readTable("subdomains");
const PATHS = readTable("paths");

describe("isImageCdnUrl", () => {
  it("recognizes every CDN unpic does", () => {
    expect([DOMAINS.length, SUBDOMAINS.length, PATHS.length].every((count) => count > 5)).toBe(
      true,
    );
    const urls = [
      ...DOMAINS.map((host) => `https://${host}/a.png`),
      ...SUBDOMAINS.map((host) => `https://my-app.${host}/a.png`),
      ...PATHS.map((path) => `https://example.com${path}a.png`),
    ];
    expect(urls.filter((url) => !getProviderForUrl(url))).toEqual([]);
    expect(urls.filter((url) => !isImageCdnUrl(url))).toEqual([]);
  });

  it("gives unpic's answer for other forms of these URLs", () => {
    const hosts = [
      ...DOMAINS,
      ...SUBDOMAINS,
      "example.com",
      "localhost:3000",
      "10.0.0.5",
      "[::1]",
      "imgix.net.example.com",
      "raw.githubusercontent.com",
    ];
    const starts = ["https://", "http://", "//", "HTTPS://", "https://a.", "https://a-"];
    const paths = ["", "/a.png", "/A.PNG?w=1#x", ...PATHS, ...PATHS.map((path) => `/x${path}`)];
    const urls = hosts
      .flatMap((host) => starts.flatMap((start) => paths.map((path) => start + host + path)))
      // "https://a.10.0.0.5" doesn't parse, and next/image rejects it earlier.
      .filter((url) => URL.canParse(url, "http://n"));
    expect(urls.filter((url) => isImageCdnUrl(url) !== Boolean(getProviderForUrl(url)))).toEqual(
      [],
    );
  });

  it("does not recognize a URL that doesn't parse", () => {
    expect(isImageCdnUrl("https://")).toBe(false);
  });
});

describe("next/image with a remote src", () => {
  const render = (props: Partial<React.ComponentProps<typeof Image>>) =>
    renderToStaticMarkup(
      React.createElement(Image, {
        src: "https://images.unsplash.com/photo-1",
        alt: "",
        width: 300,
        height: 200,
        ...props,
      }),
    );
  const blur = { placeholder: "blur", blurDataURL: "data:image/png;base64,AAAA" } as const;

  it("adds a srcSet in the CDN's URL format", () => {
    const html = render(blur);
    expect(html).toContain("https://images.unsplash.com/photo-1?w=600&amp;h=400");
    expect(html).toContain("background-image:url(data:image/png;base64,AAAA)");
  });

  it("preloads one of the CDN's images, not the original", () => {
    for (const props of [{ priority: true }, { preload: true }]) {
      const preloads = render(props).match(/<link [^>]*>/g);
      expect(preloads).toHaveLength(1);
      expect(preloads![0]).toContain('imageSrcSet="https://images.unsplash.com/photo-1?w=300');
      expect(preloads![0]).not.toContain("href=");
    }
  });

  it("shows the blur placeholder of an image on a host that is not an image CDN", () => {
    const html = render({ src: "https://example.com/a.png", ...blur });
    expect(html).toContain("background-image:url(data:image/png;base64,AAAA)");
    // unpic passes its own props to the <img> of an image it doesn't recognize.
    expect(html).not.toContain(" background=");
  });
});
