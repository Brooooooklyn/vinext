# Ideas that were studied but not built

Each was worked out from the source code, the traces of the hosted run of 22 December 2026 and Cloudflare's documentation, and then
checked by a second reader. "Guess" and "calculated" mean that nobody has measured it.

## Static pages as static files

Today every page and every file in `public/` goes through the Worker (`runWorkerFirst: ["/*", ...]`). A page that is fully static, such as
the landing page, could be a static asset: Cloudflare then answers near the visitor, starts no isolate and charges nothing for it.
The routing works in Cloudflare's local asset router, with a line `/ /_vinext/pages/index.html 200` in `_redirects` and only the paths
of `proxy.ts` in `runWorkerFirst`.

Measured on 24 December 2026 with the landing page's HTML put into the build by hand (`results/static-live.json`): the first byte arrives after
30 ms, instead of 78 through the Worker. Vercel's cached page takes 36. Part of the difference is the way to the Worker, which was placed in
Virginia, next to the API, while the client reached Cloudflare in Chicago. A Worker without a placement would lose less.

It is not a change of configuration only:

- A client navigation asks for the same URL and would get HTML, so the browser loads the whole page. The payload needs a URL of its own,
  `Content-Type: text/x-component` and the `X-Vinext-RSC-Compatibility-Id` header, and the client must know which routes are static. The code
  for `output: "export"` does most of this, but for the whole build, not for one route.
- A Server Action posted to such a page gets 405, draft mode is ignored, and `revalidatePath` and `revalidateTag` have no effect.
- The page is also reachable under `/_vinext/pages/`, so it needs a canonical link.
- It must be refused for pages that `proxy.ts`, conditional redirects, rewrites, headers or locale detection can touch.

First step without any change to vinext: list only the paths of `proxy.ts` in `runWorkerFirst`. The files in `public/` then no longer cost
a Worker request.

For pages with `revalidate` and pages behind `proxy.ts`, a second Worker without a placement could do the cache lookup near the visitor
and call the app's Worker only on a miss. That is a large change.

Not recommended: Workers Cache on the app's own entrypoint. Its key has no cookies and no host, it stores answers without `Cache-Control`
for two hours, and it makes static files billable.

## Lookups of pages that are not in the cache

A lookup that misses took 108 ms in the median on the product page. 71 ms of it is R2 looking for a key that does not exist; about 30 ms
more is the way through the cache. The category listing missed in 10 ms only because its key was asked for again within a second. Patch 01
avoids the lookup for pages that can never be stored. For true misses the metadata Durable Object could say "not there" sooner (guess:
30 to 40 ms), but then every crawler loads that one object, and the order of all writes has to be proven again.

## The first page in each isolate

The first page that an isolate renders costs about 100 ms more CPU time than later ones, half or more of it for V8 to parse and
compile. Next.js pays about the same, but once for each process, and on Vercel one warm process answered all 40 requests of a page. No unused code
was found whose removal would save more than a few ms.

Patch 02 moves the loading into the start of the isolate, which Cloudflare does not bill according to its documentation. A third
variant that also loads React's HTML renderer there was tried on one machine. The first product page then took 88 ms of CPU time instead
of 115 with `b` and 142 without, but start and first page together took about 20 ms more, and one module that may not run at start would
take down the whole Worker, API routes included. It is not among the patches.

## Data-cache reads and the check of their tags, side by side

A request that finds something in the data cache asks afterwards when the tags of its page were last invalidated. Asking both at the same
time would save about 7 ms in the median (from 18.5 to 12.0 ms of waiting; calculated from traces, never measured). A patch was written and
rejected: an invalidation that completes while the answer is on its way is missed, and old data can then be stored as new, for
example by a request that shares the lookup or by an `unstable_cache` entry made from it. The same patch for cached `fetch()` only has
the same fault.

### The same fault is in vinext today

It is rarer, but the order that vinext uses now does not rule it out. The answer about the tags is asked for after the first hit of a request and then kept
for the whole request (`tagExpirations` in `packages/cloudflare/src/cache/response-store-data.runtime.ts`). If `revalidatePath()`
completes in between, a later read in the same request still accepts old entries. A test with a stand-in for the Response Store on the unchanged
commit 49cd997 gave three results: the late read returned old data, another request that began 105 ms after the invalidation stored a page with it,
and so did an `unstable_cache` entry. Asking for each read removed it in the test, at the price of one call to a Durable Object per hit.

Keeping the answer is deliberate: `response-store-data.test.ts` requires it, and Next.js does the same for `'use cache'`. For a cached
`fetch()`, however, Next.js checks the tags at every read. None of the patches changes this code.

## A cheaper placeholder for images that wait for their URL formats

Patch 12 shows a transparent SVG for each photo that waits. Chromium builds a small document for each, about 1 ms of main-thread time. One SVG for all photos costs
nothing, but Chromium then downloads lazy photos far below the window at once. A transparent GIF of the photo's size is cheaper for small photos only, because the
browser keeps every pixel of it in memory. For 36 photos in view, in Chromium, medians of five runs:

| Size of the photo | SVG for each: CPU, extra memory | GIF for each: CPU, extra memory |
| ----------------- | ------------------------------- | ------------------------------- |
| 400 x 300         | 60 ms, 14 MB                    | 50 ms, 33 MB                    |
| 1200 x 800        | 60 ms, 14 MB                    | 190 ms, 153 MB                  |
| 4000 x 3000       | 60 ms, 14 MB                    | 660 ms, 483 MB                  |

## Streamed answers, such as an AI chat

The chat stream of the benchmark (50 chunks, one every 20 ms) is the one request where vinext with all patches stays far behind: about 4 ms of
CPU time against 2.4 for Next.js. In runs that change one part at a time, the cost splits like this:

| Same route                                                         | CPU ms per request |
| ------------------------------------------------------------------ | ------------------ |
| Node.js without a framework                                        | 0.9                |
| workerd without a framework                                        | 2.1                |
| Next.js                                                            | 2.6                |
| vinext with all patches, without its stream wrapper (not safe)     | 2.9                |
| vinext with all patches                                            | 4.1                |
| vinext with all patches, two tokens in each chunk, one every 40 ms | 2.5                |

The last row comes from a series of its own, in which vinext took 4.4 ms.

Differences between two series of the same variant reach 25%, and the gap to Next.js was 0.4 to 1.6 ms in the seven series on the shared CPU, 1.8 in the benchmark.

- **workerd** is most of the gap. The same route without a framework needs 0.9 to 1.6 ms more there than on Node.js, about as much as the whole gap
  in the same series. Each chunk enters the isolate twice, once for the timer and once for the next read. vinext adds about 2 ms to that, and
  Next.js about as much to Node.js.
- **vinext's wrapper.** Every body passes a JavaScript stream (`packages/vinext/src/server/defer-until-stream-consumed.ts`). It costs 0.6 to
  1.2 ms here, more than any other single part of vinext. It runs `after()`, ends the request's span and gives the source the request's `AsyncLocalStorage` store, so it cannot simply go.
- **The rest of vinext.** About 0.8 ms, most of it the same for every request, however many chunks it has, and part of it garbage collection.

No safe patch was found for a stream that is made in JavaScript, like this one. Cheaper wrappers in JavaScript gained nothing. A native pipe through an `IdentityTransformStream` saved about 9%, but
the source then learns one chunk later that the visitor has left.

Passing on another server's stream is a different case. There workerd can do the work without JavaScript, and patch 13 lets it: see `results/relay.json`.

What helps today:

- In an app: fewer, larger chunks. The cost grows with their number, not with their size.
- In a self-hosted workerd: the autogate `ts-web-streams` made vinext about 10 to 15% cheaper. It is an unfinished switch, and only a few
  cases were tested with it.
