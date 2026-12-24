import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  isFullyBufferedBody,
  keepFullyBufferedBodyData,
  markFullyBufferedBody,
  preserveFullyBufferedBodyMetadata,
  takeFullyBufferedBodyData,
} from "../packages/vinext/src/server/fully-buffered-response.js";
import { sendWebResponse } from "../packages/vinext/src/server/prod-server.js";
import { traceResponseStart } from "../packages/vinext/src/server/response-start-tracing.js";

const BODY_DATA_KEY = Symbol.for("vinext.fullyBufferedBodyData");

/** Send a response through a real Node server, and read what is on the wire. */
async function send(
  response: Response,
  encoding = "identity",
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  const server = http.createServer((req, res) => {
    sendWebResponse(response, req, res, true).catch((error: unknown) => {
      res.writeHead(res.headersSent ? res.statusCode : 500);
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    return await new Promise((resolve, reject) => {
      http
        .get({ port, agent: false, headers: { "accept-encoding": encoding } }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        })
        .on("error", reject);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, BODY_DATA_KEY);
});

describe("the data of a fully buffered body", () => {
  it("is kept only where a server asked for it", () => {
    const before = markFullyBufferedBody(new Response("text"), "text");
    expect(takeFullyBufferedBodyData(before)).toBeUndefined();

    keepFullyBufferedBodyData();
    keepFullyBufferedBodyData();
    const after = markFullyBufferedBody(new Response("text"), "text");
    expect(takeFullyBufferedBodyData(after)).toBe("text");
  });

  it("follows the body to a rebuilt response, but not to another body", async () => {
    keepFullyBufferedBodyData();
    const original = markFullyBufferedBody(new Response("text"), "text");
    const rebuilt = preserveFullyBufferedBodyMetadata(
      original,
      new Response(original.body, { status: 201 }),
    );
    expect(isFullyBufferedBody(rebuilt)).toBe(true);

    // A wrapped body is still complete, but reading it has effects of its own.
    const traced = traceResponseStart(rebuilt);
    expect(isFullyBufferedBody(traced)).toBe(true);
    expect(takeFullyBufferedBodyData(traced)).toBeUndefined();
    await expect(traced.text()).resolves.toBe("text");

    const replaced = preserveFullyBufferedBodyMetadata(rebuilt, new Response("other"));
    expect(takeFullyBufferedBodyData(replaced)).toBeUndefined();
    const cloned = markFullyBufferedBody(new Response("text"), "text");
    cloned.clone();
    expect(takeFullyBufferedBodyData(cloned)).toBeUndefined();
  });

  it("uses the body up, and is not taken from one in use", async () => {
    keepFullyBufferedBodyData();
    const taken = markFullyBufferedBody(new Response("text"), "text");
    expect(takeFullyBufferedBodyData(taken)).toBe("text");
    expect(taken.bodyUsed).toBe(true);
    expect(takeFullyBufferedBodyData(taken)).toBeUndefined();
    await expect(taken.text()).rejects.toThrow(TypeError);

    const read = markFullyBufferedBody(new Response("text"), "text");
    await read.text();
    expect(takeFullyBufferedBodyData(read)).toBeUndefined();

    const locked = markFullyBufferedBody(new Response("text"), "text");
    locked.body?.getReader();
    expect(takeFullyBufferedBodyData(locked)).toBeUndefined();
  });
});

describe.each([true, false])("sendWebResponse with a complete body (data kept: %s)", (kept) => {
  // A lone surrogate is encoded as U+FFFD, in three bytes.
  const large = `é \u{1f600} \ud800 ${"x".repeat(2000)}`;

  function complete(
    body: string | Uint8Array<ArrayBuffer>,
    init: ResponseInit = { headers: { "content-type": "text/plain" } },
  ): Response {
    if (kept) keepFullyBufferedBodyData();
    return markFullyBufferedBody(new Response(body, init), body);
  }

  it.each([
    ["a string", large],
    ["bytes", new TextEncoder().encode(large)],
    ["part of a larger buffer", new TextEncoder().encode(`..${large}..`).subarray(2, -2)],
  ])("sends %s with its length", async (_name, body) => {
    const expected = Buffer.from(large);
    const identity = await send(complete(body));
    expect(identity.headers["content-length"]).toBe(String(expected.length));
    expect(identity.headers["transfer-encoding"]).toBeUndefined();
    expect(identity.body).toEqual(expected);

    const gzip = await send(complete(body), "gzip");
    expect(gzip.headers["content-encoding"]).toBe("gzip");
    expect(gzip.headers["content-length"]).toBeUndefined();
    expect(zlib.gunzipSync(gzip.body)).toEqual(expected);

    const br = await send(complete(body), "br");
    expect(br.headers["content-encoding"]).toBe("br");
    expect(zlib.brotliDecompressSync(br.body)).toEqual(expected);
  });

  it("replaces framing headers that don't fit the body", async () => {
    const response = await send(
      complete("body", {
        headers: [
          ["content-length", "3"],
          ["transfer-encoding", "chunked"],
          ["set-cookie", "b=2"],
          ["set-cookie", "a=1"],
        ],
        status: 203,
        statusText: "Partly",
      }),
    );
    expect(response.status).toBe(203);
    expect(response.headers["content-length"]).toBe("4");
    expect(response.headers["transfer-encoding"]).toBeUndefined();
    expect(response.headers["set-cookie"]).toEqual(["b=2", "a=1"]);
    expect(response.body.toString()).toBe("body");
  });

  it("fails before it sends headers when the body was already used", async () => {
    const response = complete("body");
    await response.text();
    expect((await send(response)).status).toBe(500);

    const twice = complete("body");
    expect((await send(twice)).status).toBe(200);
    expect((await send(twice)).status).toBe(500);
  });
});
