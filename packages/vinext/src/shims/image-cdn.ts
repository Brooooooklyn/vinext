import type React from "react";
import { getCdnImageUrls } from "./image-unpic.js";

/**
 * The <img> props with the URLs of a remote image. The browser build of vinext
 * loads image-cdn.browser.ts in place of this module (see
 * plugins/browser-shims.ts), which loads unpic on demand.
 */
export function useRemoteImageUrls(
  isOnCdn: boolean,
  src: string,
  width: number,
  height: number,
  _sizes: string | undefined,
): React.ComponentProps<"img"> {
  return isOnCdn ? getCdnImageUrls(src, width, height) : { src };
}
