# Changes to vinext and workerd that the benchmark suggested

None of them is applied in this repository. [ideas.md](ideas.md) has what was studied but not built.

## vinext

Patches for commit 49cd997 (vinext 1.4.9), to be applied in this order:

```sh
git checkout 49cd997
git apply --index benchmarks/business/experiments/vinext/*.patch
```

| Patch                                    | What it changes                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 01 skip-hopeless-cache-lookups           | Pages, routes and 404s that can never be stored no longer ask the page cache before they render.                                                                                                 |
| 02 load-stages-early                     | Off by default. `VINEXT_EXPERIMENT_EAGER=a` or `b` at build time loads the request stage (a) or both stages (b) when an isolate starts. It also changes the order of the stylesheets, see below. |
| 03 encode-html-in-batches                | React's HTML writer turns text into bytes 16 KB at a time instead of piece by piece.                                                                                                             |
| 04 smaller-client-chunks                 | Browsers no longer load code of the App Router that a page does not use.                                                                                                                         |
| 05 smaller-documents                     | The built-in 401 and 403 pages are not part of every page's data, metadata is in the head, cached pages are handed over whole.                                                                   |
| 06 fewer-promises-per-request            | Fewer promises and async wrappers between a request and its page.                                                                                                                                |
| 07 no-document-prefetch-from-pages       | Links from the Pages Router to the App Router no longer prefetch whole documents.                                                                                                                |
| 08 keep-app-error-pages-off-pages-router | The App Router's error pages are not loaded on pages of the Pages Router.                                                                                                                        |
| 09 complete-bodies-skip-streams          | A body that is complete, such as JSON or a cached page, does not go through a JavaScript stream. It is sent with a `Content-Length`.                                                             |
| 10 complete-bodies-in-the-worker-entry   | The same behind the Response Store.                                                                                                                                                              |
| 11 smaller-zstd-streams                  | The Node.js server reserves less memory for each answer that it compresses with zstd.                                                                                                            |

Patches 01 to 10 were measured together, on one machine and on Cloudflare. Patch 11 concerns only the Node.js server.

Behaviour that changes with them:

- Complete bodies have a `Content-Length`. The Node.js server does not compress those under 1,024 bytes.
- Pages that the build knows to be never stored answer with `X-Vinext-Cache: BYPASS` instead of `MISS`. Others, such as a dynamic page
  without a dynamic segment, still ask the cache, about once a minute in each isolate.
- A cached Route Handler that returns a `NextResponse` over 16 MB is stored now.
- Work that a Route Handler neither awaits nor passes to `after()` or `waitUntil()` can be cut off behind a large body. It already was behind small ones.
- 404 pages are 0.1 KB larger.
- Only with `VINEXT_EXPERIMENT_EAGER`: CSS is split in another way, and with it the order of the stylesheets.
- Large pages compressed with zstd are larger: 1% at 80 KB, 10% at 760 KB, which is still smaller than gzip.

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
