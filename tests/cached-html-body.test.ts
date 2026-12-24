import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { buildAppPageCachedResponse } from "../packages/vinext/src/server/app-page-cache.js";
import {
  getCachedHtmlBody,
  MemoryCacheHandler,
  type CachedAppPageValue,
  type CachedFetchValue,
} from "../packages/vinext/src/shims/cache-handler.js";

function page(html: string): CachedAppPageValue {
  return {
    kind: "APP_PAGE",
    html,
    rscData: undefined,
    headers: undefined,
    postponed: undefined,
    status: 200,
  };
}

function fetched(body: string): CachedFetchValue {
  return {
    kind: "FETCH",
    data: { headers: {}, body, url: "https://example.test/" },
    tags: [],
    revalidate: 60,
  };
}

async function read(handler: MemoryCacheHandler, key: string): Promise<CachedAppPageValue> {
  const value = (await handler.get(key))?.value;
  if (value?.kind !== "APP_PAGE") throw new Error(`${key} is not stored`);
  return value;
}

function respond(value: CachedAppPageValue): Response {
  const response = buildAppPageCachedResponse(value, {
    cacheState: "HIT",
    isRscRequest: false,
    revalidateSeconds: 60,
  });
  if (!response) throw new Error("no response");
  return response;
}

function countedSize(handler: MemoryCacheHandler): number {
  return (handler as unknown as { currentMemoryCacheSize: number }).currentMemoryCacheSize;
}

const html = `<h1>é \u{1f600} ${"x".repeat(1000)}</h1>`;
const byteLength = Buffer.byteLength(html);

describe("a cached page's HTML bytes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("are encoded once for all hits, and every response has its own body", async () => {
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const encodings = () => encode.mock.calls.filter(([input]) => input === html).length;
    const handler = new MemoryCacheHandler();
    await handler.set("page", page(html));
    expect(encodings()).toBe(0);

    const first = respond(await read(handler, "page"));
    const second = respond(await read(handler, "page"));
    const third = respond(await read(handler, "page"));
    expect(encodings()).toBe(1);
    expect(first.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(new Set([first.body, second.body, third.body]).size).toBe(3);

    // Neither a reader that changes its bytes nor one that leaves reaches the
    // stored page or another response.
    const reader = first.body?.getReader();
    for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader?.read()) {
      chunk.value.fill(0);
    }
    await second.body?.cancel();
    await expect(third.text()).resolves.toBe(html);
    await expect(respond(await read(handler, "page")).text()).resolves.toBe(html);
  });

  it("count toward the memory limit while they are kept", async () => {
    const handler = new MemoryCacheHandler();
    await handler.set("page", page(html), { tags: ["tag"] });
    const stored = countedSize(handler);

    respond(await read(handler, "page"));
    expect(countedSize(handler)).toBe(stored + byteLength);
    respond(await read(handler, "page"));
    expect(countedSize(handler)).toBe(stored + byteLength);

    // A new render replaces the bytes along with the page.
    await handler.set("page", page(html), { tags: ["tag"] });
    expect(countedSize(handler)).toBe(stored);
    respond(await read(handler, "page"));
    expect(countedSize(handler)).toBe(stored + byteLength);

    await handler.revalidateTag("tag");
    await expect(handler.get("page")).resolves.toBeNull();
    expect(countedSize(handler)).toBe(0);
  });

  it("count again when the same page is stored again", async () => {
    // As after a failed regeneration, which stores the previous page anew.
    const handler = new MemoryCacheHandler();
    const value = page(html);
    await handler.set("page", value);
    const stored = countedSize(handler);
    respond(await read(handler, "page"));
    await handler.set("page", value);
    expect(countedSize(handler)).toBe(stored);
    await expect(respond(await read(handler, "page")).text()).resolves.toBe(html);
    expect(countedSize(handler)).toBe(stored + byteLength);
  });

  it("never evict an entry to make room", async () => {
    const probe = new MemoryCacheHandler();
    await probe.set("0", page(html));
    // Room for five pages, a fetch entry, and the bytes of one page.
    const handler = new MemoryCacheHandler(countedSize(probe) * 5 + byteLength + 1000);
    await handler.set("data", fetched("d".repeat(500)));
    for (let key = 0; key < 5; key++) await handler.set(String(key), page(html));
    const stored = countedSize(handler);

    for (let round = 0; round < 3; round++) {
      for (let key = 0; key < 5; key++) {
        await expect(respond(await read(handler, String(key))).text()).resolves.toBe(html);
      }
    }
    await expect(handler.get("data")).resolves.not.toBeNull();
    expect(countedSize(handler)).toBe(stored + byteLength);
  });

  it("are dropped before any entry when a new one needs room", async () => {
    const probe = new MemoryCacheHandler();
    await probe.set("a", page(html));
    const stored = countedSize(probe);
    // Room for three pages and the bytes of two.
    const handler = new MemoryCacheHandler(stored * 3 + byteLength * 2 + 10);
    await handler.set("a", page(html));
    await handler.set("b", page(html));
    for (const key of ["a", "b", "a"]) respond(await read(handler, key));
    await handler.set("c", page(html));
    expect(countedSize(handler)).toBe(stored * 3 + byteLength * 2);

    // Only the bytes that were not used for longest go.
    await handler.set("data", fetched("d".repeat(500)));
    expect(getCachedHtmlBody(await read(handler, "a"))).toBeInstanceOf(Uint8Array);
    expect(getCachedHtmlBody(await read(handler, "b"))).toBe(html);

    // This one needs more room than the bytes left take.
    await handler.set("large", page("l".repeat(html.length * 2)));
    await expect(handler.get("c")).resolves.toBeNull();
    await expect(handler.get("data")).resolves.not.toBeNull();
    for (const key of ["a", "b"]) {
      await expect(respond(await read(handler, key)).text()).resolves.toBe(html);
    }
  });

  it("are not kept when the page fits only as a string", async () => {
    const probe = new MemoryCacheHandler();
    await probe.set("a", page(html));
    const handler = new MemoryCacheHandler(countedSize(probe) + 10);
    await handler.set("a", page(html));

    for (let hit = 0; hit < 2; hit++) {
      await expect(respond(await read(handler, "a")).text()).resolves.toBe(html);
      expect(countedSize(handler)).toBe(countedSize(probe));
    }
  });

  it("are not kept for a page that was replaced after the request read it", async () => {
    const handler = new MemoryCacheHandler();
    await handler.set("page", page(html));
    const old = await read(handler, "page");
    await handler.set("page", page("<h1>new</h1>"));
    const stored = countedSize(handler);

    expect(getCachedHtmlBody(old)).toBe(html);
    await expect(respond(old).text()).resolves.toBe(html);
    expect(countedSize(handler)).toBe(stored);
  });

  it("are not kept for a page from another cache or one changed for the request", async () => {
    expect(getCachedHtmlBody(page(html))).toBe(html);

    const handler = new MemoryCacheHandler();
    await handler.set("page", page(html));
    const value = await read(handler, "page");
    respond(value);
    // The PPR fallback shell is a copy with this request's HTML.
    const personal = { ...value, html: "<h1>personal</h1>" };
    expect(getCachedHtmlBody(personal)).toBe("<h1>personal</h1>");
  });

  it("are freed with the page", async () => {
    setFlagsFromString("--expose-gc");
    const gc: unknown = runInNewContext("gc");
    if (typeof gc !== "function") throw new Error("gc is not exposed");

    const handler = new MemoryCacheHandler();
    await handler.set("page", page(html));
    const bytes = await (async () => {
      const body = getCachedHtmlBody(await read(handler, "page"));
      if (typeof body === "string") throw new Error("expected bytes");
      return new WeakRef(body);
    })();
    await new Promise((resolve) => setImmediate(resolve));
    gc();
    expect(bytes.deref()?.byteLength).toBe(byteLength);

    await handler.set("page", null);
    await vi.waitFor(() => {
      gc();
      // A failed assertion on the bytes themselves would keep them.
      expect(bytes.deref() === undefined).toBe(true);
    });
  });
});
