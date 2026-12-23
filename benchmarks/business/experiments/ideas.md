# Ideas that were studied but not built

Each was worked out from the source code, the traces of the hosted run of 22 December 2026 and Cloudflare's documentation, and then
checked by a second reader. "Guess" and "calculated" mean that nobody has measured it.

## Static pages as static files

Today every page and every file in `public/` goes through the Worker (`runWorkerFirst: ["/*", ...]`). A page that is fully static, such as
the landing page, could be a static asset: Cloudflare then answers near the visitor, starts no isolate and charges nothing for it.
The routing works in Cloudflare's local asset router, with a line `/ /_vinext/pages/index.html 200` in `_redirects` and only the paths
of `proxy.ts` in `runWorkerFirst`. The time to the first byte is unknown, because no static file was measured on the hosts.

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
compile. Next.js pays about the same, but once for each process, and Vercel sent all requests of the test to one process. No unused code
was found whose removal would save more than a few ms.

Patch 02 moves the loading into the start of the isolate, which Cloudflare does not bill according to its documentation. A third
variant that also loads React's HTML renderer there was tried on one machine. The first product page then took 88 ms of CPU time instead
of 115 with `b` and 142 without, but start and first page together took about 20 ms more, and one module that may not run at start would
take down the whole Worker, API routes included. It is not among the patches.
