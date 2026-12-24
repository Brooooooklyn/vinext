// The tables of the report that are written by hand. data.mjs turns them into report/data/.
export const PATCHES = [
  {
    n: "1",
    change: "Pages that can never be stored no longer ask the page cache before they render.",
    helps:
      "Time inside the Worker. On the product page that question took 108 ms in the traced run of 22 December and about 177 ms on 23 December.",
    watch:
      "Pages that the build knows to be never stored answer X-Vinext-Cache: BYPASS instead of MISS. Others, such as the admin table, still ask once a minute in each isolate.",
  },
  {
    n: "2",
    change: "An isolate can load all code when it starts. Off unless switched on for the build.",
    helps:
      "Cold starts on Cloudflare. With patches 1 to 10 and this one switched on, the first answer took 389 ms in the median of five samples, today's vinext 629 in the same turns. With this one off, five other samples gave 549 against 687, so part of the gain comes from the other patches. No effect on one machine.",
    watch: "Only when switched on: stylesheets are split and ordered in another way.",
  },
  {
    n: "3",
    change: "React's HTML is turned into bytes 16 KB at a time instead of piece by piece.",
    helps: "CPU time of large pages.",
    watch: "Nothing known.",
  },
  {
    n: "4",
    change: "Browsers no longer load code of the App Router that a page does not use.",
    helps: "16 KB less JavaScript on a first visit.",
    watch:
      "In apps with both routers, App Router pages load one more file and 0.4 KB more for the last of these changes (layer 16 of the stack). Their HTML is 0.1 KB larger for it.",
  },
  {
    n: "5",
    change:
      "The built-in 401 and 403 pages are not part of every page any more, and cached pages are handed over whole.",
    helps: "Page size, and CPU time of cached pages.",
    watch:
      "Titles and other tags from generateMetadata() that are ready when the document starts are now in <head>, as in Next.js, not in <body>.",
  },
  {
    n: "6",
    change: "Fewer promises and wrappers between a request and its page.",
    helps:
      "CPU time of cached pages: about 15 to 20% less. For other requests this run shows no clear gain. Measured on its own, layer 23 of the stack took about 20% off the CPU time of the JSON search.",
    watch: "Nothing known.",
  },
  {
    n: "7",
    change: "Links from the Pages Router to the App Router no longer load whole documents ahead.",
    helps: "Traffic and server work.",
    watch: "Nothing known.",
  },
  {
    n: "8",
    change: "The App Router's error pages are not loaded on pages of the Pages Router.",
    helps: "JavaScript of the Pages Router: 153 to 127 KB, together with patch 4.",
    watch: "Nothing known.",
  },
  {
    n: "9",
    change:
      "Answers that are complete, such as JSON or a cached page, skip JavaScript streams and carry a Content-Length. A Route Handler whose answer is not cached must return a NextResponse for this, not a plain Response.",
    helps: "CPU time of APIs and cached pages.",
    watch:
      "Under many parallel requests workerd holds more memory. The Node.js server does not compress such answers under 1,024 bytes. Work that a Route Handler does not await can be cut off behind a large answer.",
  },
  {
    n: "10",
    change: "The same for answers that pass the Response Store on Cloudflare.",
    helps:
      "Meant to save CPU time of APIs on Cloudflare. The hosted run, with 34 requests for each of two APIs, was too small to show it.",
    watch: "Nothing known.",
  },
  {
    n: "11",
    change:
      "vinext's Node.js server reserves less memory for each answer that it compresses with zstd, and tells zstd the size of complete answers.",
    helps: "Self-hosting without a CDN that compresses. Workers are not affected.",
    watch:
      "The admin table, a streamed page of 660 KB, gets 10% larger, which is still smaller than with gzip. The product page grows by 0.5%.",
  },
  {
    n: "12",
    change:
      "next/image no longer brings the address formats of all image services to every page, only to pages that show an image from one of them.",
    helps: "10 KB less JavaScript on every measured page.",
    watch:
      "On pages with images from an image service: 2 KB less instead of 10, and after a click to such a page the first photos of a visit appear about 0.2 s later on a slow connection. Not tested in Firefox and Safari.",
  },
  {
    n: "13",
    change:
      "A route that returns another server's stream unchanged, such as an AI provider's answer, lets workerd pass it on itself.",
    helps:
      "CPU time of such streams. On one machine: about 40% less with 50 chunks, 15 to 20% less with 10, no change with one. On Cloudflare, median: 6 ms instead of 19 with 50 chunks, 5 instead of 8 with 10.",
    watch:
      "Needs compatibility date 2026-11-17, or two flags, and a workerd from mid-October 2026 or later. No gain for apps whose Worker has an entry of its own that calls vinext, or for routes that call after() before they answer.",
  },
];

export const WORKERD = [
  {
    change: "Copy and fill bytes with memcpy and memset (kj copyFrom and fill)",
    found:
      "clang compiles these to loops over single bytes. Decoding 4 KB of text with one accented letter takes 40 µs, in Node.js 0.8 µs.",
    effect: "The same text takes 6 µs. Whole pages: about 1% less CPU, which is within the noise.",
    state:
      "Source patch, not built yet. Measured with a release binary in which 15 of these loops were changed.",
  },
  {
    change: "Decode text with simdutf instead of ICU",
    found: "The same slow TextDecoder.",
    effect:
      "In a stand-alone test, which does not have the slow loops of the row above, 4 KB of such text take 0.3 µs instead of 3.9. Not measured in workerd.",
    state:
      "Source patch, not built yet. workerd is about to replace this decoder itself: its new one, still behind the autogate TS_TEXT_DECODER, takes 3 µs instead of 40.",
  },
  {
    change: "Give new objects more room: a semi-space of 32 MB instead of 4 MB",
    found:
      "With the memory limit of 128 MB, V8 gets only 4 MB for new objects between two clean-ups, and has to clean up often.",
    effect:
      "Together with the next change: 7% less CPU on average over nine requests (25% on the admin table, 4% on average over the other eight), for 54 to 115 MB more memory on rendered pages. With the first row as well: 7% less over all 24 requests.",
    state:
      "Works today with the V8 flag --max-semi-space-size=32, for self-hosted workerd only. The source patch is more careful: 8 MB at this limit, which made the admin table 25% cheaper and three other pages no cheaper.",
  },
  {
    change: "Switch on BODY_BUFFER_EXTERNAL_MEMORY",
    found:
      "Whole answers are kept in memory that V8 does not know about, so it cleans up late. With patch 9 this shows.",
    effect:
      "Together with the row above, a cached page needs 254 to 261 MB instead of 444 to 604 MB. The cached product page then needed 4 to 22% more CPU.",
    state:
      "Exists in workerd as an autogate, switched off. Self-hosters can switch it on, customers of Cloudflare cannot.",
  },
  {
    change: "Switch on TS_WEB_STREAMS",
    found:
      "Each chunk of a streamed answer crosses between JavaScript and C++ several times. The chat stream needs twice the CPU time of Node.js, without any framework.",
    effect:
      "vinext's chat stream needed about 10 to 15% less CPU time. The same route without a framework needed no less.",
    state:
      "Exists in workerd as an autogate, switched off and unfinished: only a few cases were tested with it. Self-hosters only.",
  },
  {
    change: "Smaller buffers for default reads of byte streams",
    found:
      "Every read first gets an empty buffer of 4 KB, or 16 KB when workerd itself waits for the next part of a body, and then a chunk that is often much smaller.",
    effect:
      "Estimate: reading a chunk of 100 bytes takes 7 µs instead of 11, when today's workerd is told to use a buffer of that size.",
    state:
      "Source patch, neither built nor timed. Changes a few results of the Web Platform Tests.",
  },
];

/** What would bring vinext ahead, for each row of the comparison in data.mjs. */
export const NEXT_STEP = {
  cached:
    "Next.js also computes an ETag for each of these answers, about a quarter of its CPU time on the landing page; vinext skips that.",
  other:
    "The chat stream is the only request still far behind: workerd would have to send many small chunks faster. For the rest: garbage collection, text conversion and compiling JavaScript in workerd.",
  solo: "A request that comes alone costs more on workerd than on Node.js; the reason is not known yet.",
  hosted:
    "Every new isolate loads and compiles the page's code once, and Cloudflare spreads little traffic over many isolates. More traffic for each isolate helps; loading the code when the isolate starts (patch 2) takes this work out of the request.",
  product: "Patch 1 removed the largest part. What is left is mostly CPU time, see the row above.",
  data: "About 36 of the 64 ms are CPU time, about 19 are the wait for the cached answers. A patch that shortens the wait by 7 ms (calculated) was dropped, because it could store outdated data as new.",
  admin:
    "Decide at build time that this page is never stored, so that new isolates do not ask the page cache, and reduce the CPU time of large pages.",
  firstByte:
    "Serve fully static pages as static files, near the visitor and before the Worker starts. Tried by hand with the landing page: 30 ms, and 36 on Vercel in the same run. Needs changes to client navigation, forms and draft mode.",
  coldLocal: "–",
  coldFirst: "–",
  coldSecond:
    "The second request probably reaches another cold isolate. With patch 2 switched on it took 381 ms in five samples.",
  javascript:
    "What is left is the App Router's own code for the browser. Patch 12 already took out the address formats of image services, which most pages never use.",
  ahead:
    "Not true for every page: on the dashboard and the admin table Next.js loads less ahead, 13 and 14 KB against 17 and 18.",
  compression: "–",
  cost: "–",
};
