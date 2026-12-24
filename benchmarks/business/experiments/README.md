# Changes to vinext and workerd that the benchmark suggested

[ideas.md](ideas.md) has what was studied but not built.

## vinext

The measurements were made with 13 patches for commit 49cd997 (vinext 1.4.9), and the report and the results count them that way. Each patch is now one or
more pull requests of the stack below this folder. The layers have the numbers of the branches, `claude/perf/01-...` to `claude/perf/45-...`, not those of
the pull requests on GitHub:

| Patch | Layers   | What it changes                                                                                                                                                                                                                                             |
| ----- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 01 to 06 | Pages, routes and 404s that can never be stored no longer ask the page cache before they render.                                                                                                                                                            |
| 2     | 07, 08   | Off by default. `VINEXT_EXPERIMENT_EAGER=a` or `b` at build time loads the request stage (a) or both stages (b) when an isolate starts. `b` can change the order of the stylesheets, see below.                                                             |
| 3     | 09       | React's HTML writer turns text into bytes 16 KB at a time instead of piece by piece.                                                                                                                                                                        |
| 4     | 10 to 16 | Browsers no longer load code of the App Router that a page does not use.                                                                                                                                                                                    |
| 5     | 17 to 22 | The built-in 401 and 403 pages are not part of every page's data, metadata that is ready when the document starts is in the head (not with Cache Components), cached pages are handed over whole.                                                           |
| 6     | 23 to 29 | Fewer promises, copies of the request and conversions of text between a request and its page.                                                                                                                                                               |
| 7     | 30       | Links from the Pages Router to the App Router no longer prefetch whole documents.                                                                                                                                                                           |
| 8     | 19       | The App Router's error pages are not loaded on pages of the Pages Router.                                                                                                                                                                                   |
| 9     | 31 to 37 | A body that is complete, such as JSON or a cached page, does not go through a JavaScript stream. It is sent with a `Content-Length`. A Route Handler whose answer is not cached must return a `NextResponse` for this: a plain `Response` is sent as today. |
| 10    | 38       | The same behind the Response Store.                                                                                                                                                                                                                         |
| 11    | 39       | The Node.js server reserves less memory for each answer that it compresses with zstd, and tells zstd the size of complete answers.                                                                                                                          |
| 12    | 40 to 43 | `next/image` loads the URL formats of image CDNs only for images on such a CDN. Every page of the benchmark downloads 10 KB less JavaScript.                                                                                                                |
| 13    | 44, 45   | A Route Handler that returns the body of an uncached `fetch()` as it is, such as an AI provider's tokens, no longer has every chunk read and written in JavaScript.                                                                                         |

Patches 1 to 10 were measured together, on one machine and on Cloudflare. Patch 11 concerns only the Node.js server, patch 12 only browsers:
it was tested in Chromium on one machine, not in Firefox or Safari. Patch 13 was measured in both places. On one machine: about 40% less CPU
time for such an answer with 50 chunks, 15 to 20% less with 10, no change with one (`results/relay.json`). On Cloudflare: 6 ms in the median instead
of 19 with 50 chunks, 5 instead of 8 with 10 (`results/relay-live.json`, 36 answers each).

Patch 13 needs all of the following, and changes nothing otherwise:

- a production build for Workers in which vinext's own handler is the Worker's entry, not one that is called from the app's own Worker,
- compatibility date 2026-11-17, or the flags `enable_request_signal` and `spec_compliant_dispatch_exceptions`,
- workerd 1.20261015.1 or later, which Cloudflare runs. In versions before 1.20261014.1 `request.signal` does not fire when the runtime notices only
  while it writes that the visitor left, so the patch would skip `after()` callbacks,
- workerd's own streams in C++: with the autogate `ts-web-streams` the patch does nothing,
- a body that nobody has read, cloned or changed. A route that makes or changes the stream in JavaScript, as many AI libraries do, keeps today's way,
- no `after()` before the answer is returned, no draft mode, no `HEAD`.

Requests that are traced still read the first chunk in JavaScript, because the span "start response" needs it. On Cloudflare that is every request of a
Worker with observability switched on, also when only its logs are on.

The main changes in behaviour. Each pull request has the full list of its own:

- Complete bodies have a `Content-Length`. The Node.js server does not compress those under 1,024 bytes.
- Pages that the build knows to be never stored answer with `X-Vinext-Cache: BYPASS` instead of `MISS`. Others, such as a dynamic page
  without a dynamic segment, still ask the cache, about once a minute in each isolate.
- A response that another isolate has stored can be missed for up to a minute, if this isolate has just seen one for the same URL or route refused.
- A cached Route Handler that returns a `NextResponse` over 16 MB is stored now.
- An `after()` callback that is registered after a complete response starts at once. In traces, spans of such responses end when vinext hands them over.
- A title from `generateMetadata()` that is ready in time wins over one that the page renders itself.
- Pages API routes: the callback of `end(data)` and the events `finish` and `close` no longer wait until something reads the body.
- Work that a Route Handler neither awaits nor passes to `after()` or `waitUntil()` can be cut off behind a large body. It already was behind small ones.
- In apps with both routers, App Router pages load one more file (0.4 KB more JavaScript, 0.1 KB more HTML), because the hooks of `next/navigation`
  have a chunk of their own (layer 16).
- Only with `VINEXT_EXPERIMENT_EAGER=b`: CSS is split in another way, and with it the order of the stylesheets.
- Large answers compressed with zstd are larger. A streamed page grows by 10% at 660 KB (the admin table with 500 rows), the JSON of many products by 1 to 3% at
  350 KB to 3.5 MB. Both are still smaller than with gzip. The product page (77 KB) grows by 0.5%. The CPU times in `results/ab-zstd.jsonl` were
  measured before complete bodies over 128 KB got a larger window. None of the requests in it has such a body.
- Under many parallel requests workerd holds more memory for complete answers, because it keeps them where V8 does not see them: 521 instead of 199 MB for
  the cached product page with layer 18, 370 instead of 287 MB for the JSON search with layer 32, 267 instead of 172 MB for the Pages API route with layer 35.
  What this means for Cloudflare's limit of 128 MB per isolate was not tested under load.
- The Node.js process holds more memory when it compresses with zstd under load, about as much as with gzip: 569 instead of 331 MB in the JSON search.
- Patch 12, only for images on an image CDN that `next/image` knows, such as Unsplash or Cloudinary:
  - A page with such an image saves 2 KB instead of 10 KB, and loads one more script after hydration.
  - The first such images that a visit shows after a client navigation appear one script round trip later: after about 440 ms instead of 240 to 270 at 150 ms
    of latency. Until then a transparent image of the same size stands there, with an empty `alt`. `complete` can already be true for it.
  - The placeholders cost about 1 ms of main-thread time for each photo in view, once per visit: 121 ms instead of 82 for a grid of 36 photos.
  - An image in the server's HTML goes blank for one round trip if React builds it again before that script has loaded.
  - If the first such image of a visit opens inside a `<ViewTransition>`, an empty box is animated, and the photo appears after it.
  - If its `src` changes before the script has loaded, the old image stays until then, and its `load` event does not reach the app.
  - Without `data:` in the `img-src` of a Content-Security-Policy, the browser logs an error for the placeholder. The photo still loads.
  - `priority` and `preload` no longer download the original image as well. A blur placeholder covers the whole box, as for local images.
  - A photo that is on a page twice, with the same size but other `sizes`, can be requested earlier than its place on the page asks for.
- Patch 12, for all remote images: on hosts that are no known image CDN they are a plain `<img>`. React no longer warns in development about attributes of
  CDN images that differ from the server's. An image without a URL no longer gets a second `error` event.
- Patch 13: if the visitor leaves while such a body is sent, `after()` callbacks that were added meanwhile run about 1 ms after the app's own `abort` listeners
  instead of before them.
- Patch 13: a visitor who closes the connection 1 to 3 ms after a chunk is noticed only at the next chunk more often than today, because the chunk is sent sooner.
- Patch 13: an app that keeps a `fetch()` response and returns its body in a later request fails in another way. workerd forbids this, so it fails today too:
  the connection closes at once, and the log names the reason. With the patch the visitor gets status 200 and an empty, cut-off body, after the request's
  background work has ended, and the log only says that the code hung. The patch could remember which request fetched a body and leave all others alone. That is not done.

## workerd

Patches for commit 4e3dfb4. They apply one by one and together, but nobody has built them: the sources of V8 and Bazel's modules were not reachable.

| Patch                       | What it changes                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 01 kj-copy-fill             | `kj::ArrayPtr::copyFrom()` and `fill()` use `memcpy` and `memset`. clang compiles them to loops over single bytes. |
| 02 textdecoder-simdutf      | `TextDecoder` decodes UTF-8 with simdutf instead of ICU.                                                           |
| 03 young-generation         | The memory limit of a self-hosted workerd no longer shrinks V8's young generation to a few MB.                     |
| 04 byte-stream-default-read | Smaller buffers for default reads of byte streams.                                                                 |

`patch-binary.py` stands in for 01: it changes 15 of the byte loops in the released linux-x64 binary of workerd 1.20261217.1.

## textdecoder

Micro benchmark of `TextDecoder.decode()` in workerd and Node.js: `bash run.sh`.
