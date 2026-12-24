import type React from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { fnv1a64 } from "../utils/hash.js";
import type { useRemoteImageUrls as useServerImageUrls } from "./image-cdn.js";

/** Loaded by the first image on an image CDN. */
let getCdnImageUrls: typeof import("./image-unpic.js").getCdnImageUrls | undefined;

const subscribeToNothing = () => () => {};

/**
 * useRemoteImageUrls (see image-cdn.ts) for the browser. Nothing waits for
 * unpic, with the URL formats of every image CDN, to load:
 * - The <img> of the server's HTML keeps the URLs the server gave it.
 * - One that mounts in the browser gets its URLs once unpic has loaded. One
 *   whose image changes shows the image before until then.
 */
export const useRemoteImageUrls: typeof useServerImageUrls = (
  isOnCdn,
  src,
  width,
  height,
  sizes,
) => {
  const isHydrating = useSyncExternalStore(
    subscribeToNothing,
    () => false,
    () => true,
  );
  const image = `${width}x${height} ${src}`;
  const [shown, setShown] = useState<{ image?: string; urls: React.ComponentProps<"img"> }>(() =>
    isHydrating && isOnCdn
      ? // React doesn't set attributes while it hydrates. It has to know that
        // there is a srcSet, to remove it for an image on another host.
        { image, urls: { src, srcSet: "", sizes, suppressHydrationWarning: true } }
      : // A transparent image of the same size. A script that looks at the <img>
        // sees one that has loaded; without an image, it would see a broken one.
        // next/image itself can tell by the missing `src`. If the page's
        // Content-Security-Policy blocks data: URLs, the <img> keeps its size
        // only because it has no alt text.
        // The `id` makes the URL different for each photo. A lazy <img> whose URL
        // Chromium has already loaded for another one shows it at once, and then
        // loads its photo at once too, however far away it is.
        {
          urls: {
            alt: "",
            srcSet: `data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27${width}%27%20height=%27${height}%27%20id=%27${fnv1a64(src)}%27/%3E`,
          },
        },
  );

  const isPending = shown.image !== image;
  if (isPending) {
    const urls = isOnCdn ? getCdnImageUrls?.(src, width, height) : { src };
    if (urls) setShown({ image, urls: { ...urls, sizes } });
  }

  // An image in the server's HTML loads unpic too: for the next images.
  useEffect(() => {
    if (!isOnCdn) return;
    import("./image-unpic.js").then(
      (unpic) => {
        getCdnImageUrls = unpic.getCdnImageUrls;
        // Renders again, now with the image's URLs.
        if (isPending) setShown((current) => ({ ...current }));
      },
      () => {
        // The image itself doesn't need unpic: show it as the CDN has it.
        if (isPending) setShown({ image, urls: { src, sizes } });
      },
    );
  }, [isOnCdn, isPending, image, sizes, src]);

  if (!isPending) return { ...shown.urls, sizes };
  // Still the image before, with its own `sizes`: for others, the browser could
  // load it once more, in another size. Its events are not the new image's.
  return { ...shown.urls, onLoad: undefined, onError: undefined };
};
