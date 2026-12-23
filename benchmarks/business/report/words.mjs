// The two tables of the report that are written by hand. data.mjs turns them into report/data/.
export const PATCHES = [
  {
    n: "1",
    change: "Pages that can never be stored no longer ask the page cache before they render.",
    helps:
      "Time inside the Worker: that question took 111 ms on the product page, live, in the median.",
    watch: "These pages answer X-Vinext-Cache: BYPASS instead of MISS.",
  },
  {
    n: "2",
    change: "An isolate can load all code when it starts. Off unless switched on for the build.",
    helps: "Meant for cold starts on Cloudflare.",
    watch: "Stylesheets are split and ordered in another way.",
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
    watch: "Nothing known.",
  },
  {
    n: "5",
    change:
      "The built-in 401 and 403 pages are not part of every page any more, and cached pages are handed over whole.",
    helps: "Page size, and CPU time of cached pages.",
    watch: "404 pages are 0.1 KB larger.",
  },
  {
    n: "6",
    change: "Fewer promises and wrappers between a request and its page.",
    helps: "CPU time of every request, a little.",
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
      "Answers that are complete, such as JSON or a cached page, skip JavaScript streams and carry a Content-Length.",
    helps: "CPU time of APIs and cached pages.",
    watch:
      "The Node.js server does not compress them under 1,024 bytes. Work that a Route Handler does not await can be cut off behind a large answer.",
  },
  {
    n: "10",
    change: "The same for answers that pass the Response Store on Cloudflare.",
    helps: "CPU time of APIs on Cloudflare.",
    watch: "Nothing known.",
  },
];

export const WORKERD = [
  {
    change: "Copy and fill bytes with memcpy and memset (kj copyFrom and fill)",
    found:
      "clang compiles these to loops over single bytes. Decoding 4 KB of text with one accented letter takes 38 µs, in Node.js 0.8 µs.",
    effect: "The same text takes 6 µs. Whole pages: about 1% less CPU, which is within the noise.",
    state: "Source patch, not built yet. Measured with a changed release binary.",
  },
  {
    change: "Decode text with simdutf instead of ICU",
    found: "The same slow TextDecoder.",
    effect: "13 times faster in a stand-alone test of the new code. Not measured in workerd.",
    state:
      "Source patch, not built yet. workerd has another fast decoder already, switched off (autogate TS_TEXT_DECODER).",
  },
  {
    change: "Keep the space for new objects at 32 MB",
    found:
      "With the memory limit of 128 MB, V8 gets only 8 MB for new objects and has to clean up often.",
    effect: "7% less CPU on average over nine pages, for up to 80 MB more memory.",
    state: "Source patch, not built yet. Measured with a V8 flag. For self-hosted workerd only.",
  },
  {
    change: "Switch on BODY_BUFFER_EXTERNAL_MEMORY",
    found: "Whole answers are kept in memory that V8 does not know about, so it cleans up late.",
    effect:
      "Together with the setting above, a cached page needs 254 to 261 MB instead of 444 to 604 MB.",
    state: "Exists in workerd as an autogate, switched off.",
  },
  {
    change: "Smaller buffers for default reads of byte streams",
    found:
      "Every read first gets an empty buffer of 4 KB, and then a chunk that is often much smaller.",
    effect: "Reading a small chunk takes about 7 µs instead of 11 µs. Whole pages: not measured.",
    state: "Source patch, not built yet. Changes a few results of the Web Platform Tests.",
  },
];
