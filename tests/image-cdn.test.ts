/**
 * Remote images on an image CDN that unpic has a URL format for.
 *
 * The browser loads unpic only for such an image, and may have to show it
 * earlier, so vinext has to know without unpic which URLs unpic recognizes and
 * how it lays out their images.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vite-plus/test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isImageCdnUrl } from "../packages/vinext/src/shims/image-cdn-url.js";
import { getCdnImageLayout } from "../packages/vinext/src/shims/image-props.js";
import { getCdnImageUrls } from "../packages/vinext/src/shims/image-unpic.js";
import Image from "../packages/vinext/src/shims/image.js";

type ImgProps = React.ComponentProps<"img">;

const vinextPackage = new URL("../packages/vinext/package.json", import.meta.url).pathname;
const { Image: UnpicImage } = createRequire(vinextPackage)("@unpic/react") as {
  Image: { render: (props: object, ref: null) => React.ReactElement<ImgProps> };
};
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

describe("the props of an image on a CDN", () => {
  const image = {
    id: "cdn",
    src: "https://images.unsplash.com/photo-1",
    alt: "A photo",
    width: 300,
    height: 200,
    className: "photo",
    loading: "lazy",
    decoding: "async",
  } as const;

  it.each<[string, ImgProps]>([
    ["an image", {}],
    ["an image with sizes", { sizes: "50vw" }],
    ["an image with styles", { style: { color: "transparent", width: "50%", height: "auto" } }],
    ["a decorative image", { alt: "" }],
    ["a decorative image with a role", { alt: "", role: "none" }],
    ["an eager image", { loading: "eager", fetchPriority: "high" }],
    ["a CDN recognized by its path", { src: "https://example.com/_ipx/w_300/a.png" }],
  ])("are unpic's for %s", (_name, override) => {
    const { src, ...props } = { ...image, ...override } as typeof image;
    const { ref: _ref, ...unpicProps } = UnpicImage.render(
      { src, ...props, layout: "constrained" },
      null,
    ).props;
    expect(unpicProps.srcSet).toContain(" 300w,");
    expect({
      ...getCdnImageLayout(props),
      ...getCdnImageUrls(src, props.width, props.height),
    }).toEqual(unpicProps);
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

  it("renders a plain <img> for a host that is not an image CDN", () => {
    const html = render({ src: "https://example.com/a.png", ...blur });
    expect(html).toMatch(/^<img [^>]*src="https:\/\/example\.com\/a\.png"[^>]*>$/);
    expect(html).toContain('width="300" height="200"');
    expect(html).toContain("background-image:url(data:image/png;base64,AAAA)");
    // unpic passes its own props to the <img> of an image it doesn't recognize.
    expect(html).not.toMatch(/ (?:layout|background|srcSet)=/);
  });

  it("renders a plain <img> for a fill image on a CDN", () => {
    const html = render({ width: undefined, height: undefined, fill: true });
    expect(html).toContain('data-nimg="fill"');
    expect(html).toContain('src="https://images.unsplash.com/photo-1"');
    expect(html).not.toContain("srcSet");
  });
});
