// Fills the memory of its isolate, for live/memory.mjs: /<key>/<mode>/<MB>. The key is there so
// that nobody else can use it. The headers of an answer say which isolate it was, how many requests
// that isolate has answered, and how many MB it keeps.
const MB = 1 << 20;
const letters = new Uint8Array(MB).fill(97);
const decoder = new TextDecoder();
const kept = [];
let keptMb = 0;
let isolate;
let count = 0;

const MODES = {
  /** Keeps nothing and sends nothing. */
  ping: () => "ok",
  /** Keeps strings of 1 MB. Decoding makes a new one in one piece, with one byte per letter. */
  text(mb) {
    for (let i = 0; i < mb; i++) kept.push(decoder.decode(letters));
    keptMb += mb;
    return "ok";
  },
  /** Keeps an ArrayBuffer. It is filled, because memory that was never written to may not count. */
  buffer(mb) {
    kept.push(new Uint8Array(mb * MB).fill(97));
    keptMb += mb;
    return "ok";
  },
  /** Sends an ArrayBuffer as a whole answer, and keeps nothing. */
  dropped: (mb) => new Uint8Array(mb * MB).fill(97),
  /** Sends as much in chunks of 64 KB, each made when it is needed, and keeps nothing. */
  stream(mb) {
    let left = mb * 16;
    return new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(MB / 16).fill(97));
        if (--left === 0) controller.close();
      },
    });
  },
};

export default {
  fetch(request, env) {
    const [, key, mode, size] = new URL(request.url).pathname.split("/");
    const mb = Number(size);
    if (key !== env.KEY || !Object.hasOwn(MODES, mode) || !(mb >= 1 && mb <= 64))
      return new Response("Not found", { status: 404 });
    isolate ??= crypto.randomUUID().slice(0, 8);
    count++;
    // live/collect.mjs looks for this line.
    console.log(JSON.stringify({ bench: request.headers.get("x-bench-id"), isolate, count }));
    const body = MODES[mode](mb);
    return new Response(body, {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "no-store, no-transform",
        "x-run": env.RUN,
        "x-isolate": isolate,
        "x-count": String(count),
        "x-kept-mb": String(keptMb),
      },
    });
  },
};
