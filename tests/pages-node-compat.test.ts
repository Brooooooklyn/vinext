import { describe, expect, it, vi } from "vite-plus/test";
import { once } from "node:events";
import {
  createPagesApiReqRes,
  createPagesReqRes,
} from "../packages/vinext/src/server/pages-node-compat.js";
import { isFullyBufferedBody } from "../packages/vinext/src/server/fully-buffered-response.js";
import type { PagesReqResResponse } from "../packages/vinext/src/server/pages-node-compat.js";
import type { NextApiHandler, NextApiRequest, NextApiResponse, PreviewData } from "next";

declare module "next" {
  // oxlint-disable-next-line typescript/consistent-type-definitions
  interface NextApiRequest {
    userId?: string;
  }
}

type NextApiRequestPreviewFields = Pick<NextApiRequest, "preview" | "draftMode" | "previewData">;

const emptyNextApiRequestPreviewFields: NextApiRequestPreviewFields = {};

const previewDataValues: PreviewData[] = ["preview", false, {}, undefined];

function exerciseNextApiRequestPreviewTypes(req: NextApiRequest): NextApiRequestPreviewFields {
  req.query.missing = undefined;
  req.cookies.missing = undefined;
  req.body = undefined;
  req.body = { nested: true };
  req.env.EXAMPLE = undefined;
  req.env.EXAMPLE = "value";
  void (req.env.EXAMPLE satisfies string | undefined);
  req.preview = false;
  req.preview = undefined;
  req.draftMode = false;
  req.draftMode = undefined;
  req.previewData = false;
  req.previewData = undefined;

  return {
    preview: req.preview,
    draftMode: req.draftMode,
    previewData: req.previewData,
  };
}

function exerciseNextApiResponsePreviewTypes(res: NextApiResponse): Promise<void> {
  const temporaryRedirectResponse: NextApiResponse = res.redirect("/next");
  const permanentRedirectResponse: NextApiResponse = res.redirect(308, "/next");
  res.setPreviewData({ draft: true }, { maxAge: 60, path: "/preview" });
  res.clearPreviewData({ path: "/preview" });
  res.setDraftMode({ enable: true });
  void temporaryRedirectResponse;
  void permanentRedirectResponse;
  return res.revalidate("/preview", { unstable_onlyGenerated: true });
}

const nextApiHandler: NextApiHandler<{ ok: boolean }> = (req, res) => {
  req.query.optional = undefined;
  req.cookies.optional = undefined;
  req.userId = "user-123";
  const userId: string | undefined = req.userId;
  res.status(200).json({ ok: true });
  void userId;
};

void exerciseNextApiResponsePreviewTypes;
void exerciseNextApiRequestPreviewTypes;
void emptyNextApiRequestPreviewFields;
void previewDataValues;
void nextApiHandler;

describe("Pages Node compat response", () => {
  it.each([204, 205, 304])(
    "creates a bodyless %i response while preserving custom headers",
    async (status) => {
      // Ported from Next.js: test/e2e/api-support/pages/api/status-204.js
      // https://github.com/vercel/next.js/blob/canary/test/e2e/api-support/pages/api/status-204.js
      const { res, responsePromise } = createPagesReqRes({
        body: undefined,
        query: {},
        request: new Request("https://example.test/api/status-204"),
        url: "/api/status-204",
      });

      res.setHeader("Surrogate-Control", "max-age=14400");
      res.setHeader("Content-Type", "text/plain");
      res.setHeader("Content-Length", "18");
      res.setHeader("Transfer-Encoding", "chunked");
      res.status(status);
      const finished = once(res, "finish");
      res.write("discard-one");
      res.write("discard-two");
      res.end("discard-three");

      const response = await responsePromise;
      expect(response.status).toBe(status);
      expect(response.headers.get("surrogate-control")).toBe("max-age=14400");
      expect(response.headers.get("content-type")).toBeNull();
      expect(response.headers.get("content-length")).toBeNull();
      expect(response.headers.get("transfer-encoding")).toBeNull();
      expect(response.body).toBeNull();
      await expect(response.text()).resolves.toBe("");
      await finished;
      expect((res as unknown as { bufferedChunks: Buffer[] }).bufferedChunks).toHaveLength(0);
    },
  );

  describe("a body written with a single end()", () => {
    async function answer(write: (res: PagesReqResResponse) => void): Promise<Response> {
      const { res, responsePromise } = createPagesReqRes({
        body: undefined,
        query: {},
        request: new Request("https://example.test/api/whole"),
        url: "/api/whole",
      });
      write(res);
      return responsePromise;
    }

    it.each<[string, (res: PagesReqResResponse) => void, string, string | null]>([
      ["res.json()", (res) => res.json({ a: "é" }), '{"a":"é"}', "application/json; charset=utf-8"],
      ["res.send() of a string", (res) => res.send("text"), "text", "text/plain"],
      [
        "res.send() of an object",
        (res) => res.send({ a: 1 }),
        '{"a":1}',
        "application/json; charset=utf-8",
      ],
      [
        "res.send() of a Buffer",
        (res) => res.send(Buffer.from("bytes")),
        "bytes",
        "application/octet-stream",
      ],
      // Fetch would type a string body as text/plain. Node sets no type.
      ["res.end() of a string", (res) => res.end("raw"), "raw", null],
      ["res.end() of bytes", (res) => res.end(new Uint8Array([104, 105])), "hi", null],
      ["res.end() with an encoding", (res) => res.end("é", "utf8"), "é", null],
      ["res.end() of a lone surrogate", (res) => res.end("\ud800"), "\ufffd", null],
    ])("answers %s with the data itself", async (_name, write, body, contentType) => {
      const response = await answer((res) => {
        res.setHeader("Set-Cookie", ["b=2; Path=/", "a=1; Path=/"]);
        res.appendHeader("Set-Cookie", "c=3; Path=/");
        res.setHeader("Transfer-Encoding", "chunked");
        write(res);
      });

      expect(isFullyBufferedBody(response)).toBe(true);
      expect(response.headers.get("content-type")).toBe(contentType);
      expect(response.headers.get("content-length")).toBe(
        String(new TextEncoder().encode(body).byteLength),
      );
      expect(response.headers.has("transfer-encoding")).toBe(false);
      expect(response.headers.getSetCookie()).toEqual([
        "b=2; Path=/",
        "a=1; Path=/",
        "c=3; Path=/",
      ]);
      await expect(response.text()).resolves.toBe(body);
    });

    it.each<[string, (res: PagesReqResResponse) => void, string]>([
      [
        "write() before end()",
        (res) => {
          res.write("one ");
          res.end("two");
        },
        "one two",
      ],
      [
        "a corked write() before end()",
        (res) => {
          res.cork();
          res.write("one ");
          res.end("two");
        },
        "one two",
      ],
      ["another encoding", (res) => res.end("aGk=", "base64"), "hi"],
      ["an empty end()", (res) => res.end(), ""],
      ["an empty string", (res) => res.end(""), ""],
      ["redirect()", (res) => void res.redirect("/next"), "/next"],
    ])("keeps the stream for %s", async (_name, write, body) => {
      const response = await answer(write);
      expect(isFullyBufferedBody(response)).toBe(false);
      await expect(response.text()).resolves.toBe(body);
    });

    it("keeps the bytes of end() when the handler reuses its Buffer", async () => {
      const buffer = Buffer.from("before");
      const response = await answer((res) => {
        res.send(buffer);
        buffer.write("after!");
      });
      buffer.fill(0);
      await expect(response.text()).resolves.toBe("before");
    });

    // Fetch takes a view of shared memory, such as a threaded WebAssembly
    // module's, for an object to convert to text, or rejects it. Node 22's also
    // rejects a resizable buffer.
    it.each<[string, () => Uint8Array]>([
      ["shared", () => new Uint8Array(new SharedArrayBuffer(16), 4, 8)],
      [
        "resizable",
        () => new Uint8Array(Reflect.construct(ArrayBuffer, [16, { maxByteLength: 32 }]), 4, 8),
      ],
    ])("sends bytes in %s memory", async (_name, allocate) => {
      const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0xff];
      const bytes = allocate();
      bytes.set(png);
      const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (const write of [
        (res: PagesReqResResponse) => res.end(bytes),
        (res: PagesReqResResponse) => res.send(buffer),
      ]) {
        const response = await answer(write);
        expect(response.headers.get("content-length")).toBe("8");
        expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(png);
      }
    });

    it.each<[string, (res: PagesReqResResponse, done: () => void) => void]>([
      ["end(data, callback)", (res, done) => res.end("data", done)],
      ["end(data, encoding, callback)", (res, done) => res.end("data", "utf-8", done)],
      ["finish", (res, done) => void res.once("finish", done).end("data")],
      ["close", (res, done) => void res.once("close", done).end("data")],
    ])("reports %s without waiting for a reader, as Node does", async (_name, write) => {
      let done!: () => void;
      const reported = new Promise<void>((resolve) => {
        done = resolve;
      });
      const response = await answer((res) => {
        write(res, done);
        expect(res.headersSent).toBe(true);
        expect(res.writableEnded).toBe(true);
      });
      await reported;
      expect(response.bodyUsed).toBe(false);
      await expect(response.text()).resolves.toBe("data");
    });

    it("reports a second end() as Node does, and keeps the first body", async () => {
      const errors: unknown[] = [];
      const response = await answer((res) => {
        res.on("error", (error) => errors.push(error));
        res.end("first");
        res.end("second");
      });
      await expect(response.text()).resolves.toBe("first");
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      expect(errors).toMatchObject([{ code: "ERR_STREAM_WRITE_AFTER_END" }]);
    });

    it("throws from end() for a status that Fetch rejects", () => {
      void answer((res) => {
        res.statusCode = 99;
        expect(() => res.end("data")).toThrow(RangeError);
      });
      expect.assertions(1);
    });
  });

  it("closes a streamed body once, and still fails it when the response fails late", async () => {
    const close = vi.spyOn(ReadableStreamDefaultController.prototype, "close");
    try {
      const start = () =>
        createPagesReqRes({
          body: undefined,
          query: {},
          request: new Request("https://example.test/api/stream"),
          url: "/api/stream",
        });
      const { res, responsePromise } = start();
      const closed = once(res, "close");
      res.write("one ");
      res.end("two");
      await expect((await responsePromise).text()).resolves.toBe("one two");
      await closed;
      expect(close).toHaveBeenCalledTimes(1);

      close.mockClear();
      const destroyed = start();
      destroyed.res.destroy();
      await expect((await destroyed.responsePromise).text()).resolves.toBe("");
      expect(close).toHaveBeenCalledTimes(1);

      const late = start();
      late.res.on("error", () => {});
      late.res.write("one ");
      late.res.end("two");
      const response = await late.responsePromise;
      late.res.destroy(new Error("late failure"));
      await expect(response.text()).rejects.toThrow("late failure");
    } finally {
      close.mockRestore();
    }
  });

  // Next.js only attaches res.revalidate() in apiResolver:
  // packages/next/src/server/api-utils/node/api-resolver.ts
  it("only exposes revalidate() on API route responses", () => {
    const request = new Request("https://example.test/page");
    const { res: pageRes } = createPagesReqRes({
      body: undefined,
      query: {},
      request,
      url: "/page",
    });
    const { res: apiRes } = createPagesApiReqRes({
      body: undefined,
      query: {},
      request,
      url: "/page",
    });

    expect(pageRes).not.toHaveProperty("revalidate");
    expect(typeof apiRes.revalidate).toBe("function");
  });

  it("does not expose process environment variables on the request", () => {
    const previousValue = process.env.VINEXT_API_REQUEST_ENV_TEST;
    process.env.VINEXT_API_REQUEST_ENV_TEST = "secret";

    try {
      const { req } = createPagesReqRes({
        body: undefined,
        query: {},
        request: new Request("https://example.test/api/env"),
        url: "/api/env",
      });

      expect(req).not.toHaveProperty("env");
    } finally {
      if (previousValue === undefined) {
        delete process.env.VINEXT_API_REQUEST_ENV_TEST;
      } else {
        process.env.VINEXT_API_REQUEST_ENV_TEST = previousValue;
      }
    }
  });

  it("setPreviewData appends both preview cookies while preserving existing cookies", () => {
    const { res } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/enable"),
      url: "/api/enable",
    });

    res.setHeader("Set-Cookie", "existing=1; Path=/");
    res.setPreviewData({ hello: "world" });

    const cookies = res.getHeader("Set-Cookie");
    if (!Array.isArray(cookies)) throw new Error("expected Set-Cookie array");
    expect(cookies).toHaveLength(3);
    expect(cookies).toEqual(
      expect.arrayContaining([
        "existing=1; Path=/",
        expect.stringMatching(/^__prerender_bypass=/),
        expect.stringMatching(/^__next_preview_data=/),
      ]),
    );
  });

  it("reads preview data from cookies emitted by setPreviewData", () => {
    const { res } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/enable"),
      url: "/api/enable",
    });

    res.setPreviewData({ hello: "world" });

    const cookies = res.getHeader("Set-Cookie");
    if (!Array.isArray(cookies)) throw new Error("expected Set-Cookie array");
    const cookieHeader = cookies.map((value) => value.split(";", 1)[0]).join("; ");

    const { req } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/preview", {
        headers: { cookie: cookieHeader },
      }),
      url: "/preview",
    });
    expect(req.previewData).toEqual({ hello: "world" });
  });

  it("accepts a bypass-only draft mode cookie with empty preview data", () => {
    const enabled = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/enable"),
      url: "/api/enable",
    });
    enabled.res.setDraftMode({ enable: true });
    const cookies = enabled.res.getHeader("Set-Cookie");
    if (!Array.isArray(cookies)) throw new Error("expected Set-Cookie array");
    expect(cookies).toHaveLength(1);
    const cookieHeader = cookies[0].split(";", 1)[0];

    const { req, res } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/read", {
        headers: { cookie: cookieHeader },
      }),
      url: "/api/read",
    });

    expect(req.preview).toBe(true);
    expect(req.draftMode).toBe(req.preview);
    expect(req.previewData).toEqual({});
    res.setDraftMode({ enable: false });
    expect(res.getHeader("Set-Cookie")).toEqual([
      expect.stringMatching(/^__prerender_bypass=; Expires=/),
    ]);
  });

  it("rejects preview data when the bypass cookie secret is wrong", () => {
    const { res } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/enable"),
      url: "/api/enable",
    });

    res.setPreviewData({ hello: "world" });

    const cookies = res.getHeader("Set-Cookie");
    if (!Array.isArray(cookies)) throw new Error("expected Set-Cookie array");
    const cookieHeader = cookies
      .map((value) => value.split(";", 1)[0])
      .map((value) =>
        value.startsWith("__prerender_bypass=") ? "__prerender_bypass=wrong-secret" : value,
      )
      .join("; ");

    const { req } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/preview", {
        headers: { cookie: cookieHeader },
      }),
      url: "/preview",
    });
    expect(req.previewData).toBe(false);
  });

  it("exposes preview state on API requests and clears both cookies", async () => {
    const enabled = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/enable"),
      url: "/api/enable",
    });
    enabled.res.setPreviewData({ hello: "world" });
    const enabledCookies = enabled.res.getHeader("Set-Cookie");
    if (!Array.isArray(enabledCookies)) throw new Error("expected Set-Cookie array");
    const cookieHeader = enabledCookies.map((value) => value.split(";", 1)[0]).join("; ");

    const { req, res, responsePromise } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/read", {
        headers: { cookie: cookieHeader },
      }),
      url: "/api/read",
    });

    expect(req.preview).toBe(true);
    expect(req.draftMode).toBe(req.preview);
    expect(req.previewData).toEqual({ hello: "world" });
    res.clearPreviewData({ path: "/docs" }).end("ok");

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(
        /^__prerender_bypass=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Path=\/docs;/,
      ),
      expect.stringMatching(
        /^__next_preview_data=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Path=\/docs;/,
      ),
    ]);
  });

  it("clears preview cookies only once per response", () => {
    const { res } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/clear"),
      url: "/api/clear",
    });

    res.clearPreviewData();
    res.clearPreviewData({ path: "/docs" });

    expect(res.getHeader("Set-Cookie")).toEqual([
      expect.stringMatching(/^__prerender_bypass=; Expires=/),
      expect.stringMatching(/^__next_preview_data=; Expires=/),
    ]);
  });

  it("does not duplicate an automatic invalid-cookie clear", () => {
    const { req, res } = createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/clear", {
        headers: { cookie: "__prerender_bypass=invalid; __next_preview_data=invalid" },
      }),
      url: "/api/clear",
    });

    expect(req.preview).toBeUndefined();
    expect(req.draftMode).toBeUndefined();
    res.clearPreviewData({ path: "/docs" });

    expect(res.getHeader("Set-Cookie")).toEqual([
      expect.stringMatching(/^__prerender_bypass=; Expires=/),
      expect.stringMatching(/^__next_preview_data=; Expires=/),
    ]);
  });
});

describe("Pages Node compat appendHeader", () => {
  function createApiResponse() {
    return createPagesReqRes({
      body: undefined,
      query: {},
      request: new Request("https://example.test/api/append"),
      url: "/api/append",
    });
  }

  it("validates appended headers at the call site like Node", () => {
    const { res } = createApiResponse();

    expect(() => res.appendHeader("x-bad", "bad\nvalue")).toThrow(
      expect.objectContaining({ code: "ERR_INVALID_CHAR" }),
    );
    expect(() => res.appendHeader("bad name", "1")).toThrow(
      expect.objectContaining({ code: "ERR_INVALID_HTTP_TOKEN" }),
    );
    expect(res.getHeader("x-bad")).toBeUndefined();
  });

  it("rejects appendHeader after writeHead like Node", () => {
    const { res } = createApiResponse();

    res.writeHead(200);
    expect(() => res.appendHeader("x-late", "1")).toThrow(
      expect.objectContaining({ code: "ERR_HTTP_HEADERS_SENT" }),
    );
  });

  it("treats Object.prototype names as ordinary headers", async () => {
    const { res, responsePromise } = createApiResponse();

    res.appendHeader("constructor", "route");
    res.appendHeader("__proto__", "route");
    res.end();

    const response = await responsePromise;
    expect(response.headers.get("constructor")).toBe("route");
    expect(response.headers.get("__proto__")).toBe("route");
  });

  it("keeps the caller's array like Node", async () => {
    const { res, responsePromise } = createApiResponse();

    const values = ["a"];
    res.appendHeader("x-list", values);
    values.push("b");
    res.appendHeader("x-list", "c");
    expect(res.getHeader("x-list")).toBe(values);

    res.end();
    const response = await responsePromise;
    expect(response.headers.get("x-list")).toBe("a, b, c");
  });

  it("stores Set-Cookie like any other header", async () => {
    const { res, responsePromise } = createApiResponse();

    res.appendHeader("Set-Cookie", "a=1; Path=/");
    expect(res.getHeader("Set-Cookie")).toBe("a=1; Path=/");
    const cookies = ["b=1; Path=/"];
    res.appendHeader("x-unrelated", "1");
    res.setHeader("Set-Cookie", cookies);
    cookies.push("c=1; Path=/");
    res.appendHeader("Set-Cookie", "d=1; Path=/");
    expect(res.getHeader("Set-Cookie")).toBe(cookies);

    res.end();
    const response = await responsePromise;
    expect(response.headers.getSetCookie()).toEqual(["b=1; Path=/", "c=1; Path=/", "d=1; Path=/"]);
  });

  it("keeps an existing scalar's type when appending to it", async () => {
    const { res, responsePromise } = createApiResponse();

    res.setHeader("x-count", 123);
    res.appendHeader("x-count", "later");
    expect(res.getHeader("x-count")).toEqual([123, "later"]);

    res.end();
    const response = await responsePromise;
    expect(response.headers.get("x-count")).toBe("123, later");
  });
});
