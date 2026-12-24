/**
 * The App Router runtime next/link loads on demand, limited to what it uses.
 *
 * Link keeps the module it loads in a variable, and a bundler that sees a
 * module's namespace escape keeps every export of it. Importing the modules
 * below directly therefore put their server halves in the browser, such as
 * `_rsc` request validation and the prerender header names. Through these
 * re-exports only the listed names stay.
 */
export { AppElementsWire } from "../../server/app-elements.js";
export {
  createRscRequestUrl,
  parseRscRequestPath,
  stripRscCacheBustingSearchParam,
} from "../../server/app-rsc-cache-busting.js";
export {
  APP_RSC_RENDER_MODE_PREFETCH_DYNAMIC_SHELL,
  APP_RSC_RENDER_MODE_PREFETCH_LOADING_SHELL,
} from "../../server/app-rsc-render-mode.js";
export {
  NEXT_ROUTER_PREFETCH_HEADER,
  NEXT_ROUTER_SEGMENT_PREFETCH_HEADER,
  VINEXT_MOUNTED_SLOTS_HEADER,
} from "../../server/headers.js";
export {
  createAppPrefetchRequestHeaders,
  discardLearningOnlyPrefetchCacheEntry,
  DYNAMIC_NAVIGATION_CACHE_TTL,
  fetchRouteTreeGatedPrefetch,
  getMountedSlotsHeader,
  getPrefetchCache,
  getPrefetchedUrls,
  getPrefetchInterceptionContext,
  hasFreshLearningOnlyPrefetchCacheEntry,
  hasNavigationFreshVisitedResponse,
  hasPrefetchCacheEntryForNavigation,
  hasSearchAgnosticPrefetchShellForRoute,
  navigateClientSide,
  PREFETCH_CACHE_TTL,
  prefetchRscResponse,
  prepareNavigationPrefetchSnapshot,
  promotePrefetchCacheEntryForNavigation,
  seedFullPrefetchFromVisitedResponse,
} from "../app-router-navigation.js";
export { resolveAppPrefetchRscRequest } from "./app-prefetch-rsc-request.js";
