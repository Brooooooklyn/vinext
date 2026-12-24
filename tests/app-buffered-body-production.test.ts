/**
 * Bodies that are complete when their handler returns, on the Node server of a
 * hybrid app: `NextResponse.json()`, a stored page or route, and a Pages API
 * route's single `res.json()`/`res.end()`. The server writes them whole, so
 * these requests read the raw response.
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import zlib from "node:zlib";
import { createBuilder } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import vinext from "../packages/vinext/src/index.js";
import { createIsolatedFixture, removeIsolatedFixtureSync } from "./helpers.js";

const FIXTURE_SOURCE_DIR = path.resolve(import.meta.dirname, "./fixtures/app-buffered-body");

type RawResponse = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

function decode({ headers, body }: RawResponse): string {
  switch (headers["content-encoding"]) {
    case "gzip":
      return zlib.gunzipSync(body).toString();
    case "br":
      return zlib.brotliDecompressSync(body).toString();
    case undefined:
      return body.toString();
    default:
      throw new Error(`unexpected encoding ${headers["content-encoding"]}`);
  }
}

describe("complete bodies on the Node server", () => {
  let port = 0;
  let fixtureDir = "";
  let server: http.Server | undefined;

  function request(
    pathname: string,
    options: { encoding?: string; method?: string; agent?: http.Agent } = {},
  ): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
      http
        .request(
          {
            port,
            path: pathname,
            method: options.method,
            agent: options.agent,
            headers: { "accept-encoding": options.encoding ?? "identity" },
          },
          (res) => {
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
          },
        )
        .on("error", reject)
        .end();
    });
  }

  function expectWhole(response: RawResponse): void {
    expect(response.headers["transfer-encoding"]).toBeUndefined();
    expect(response.headers["content-length"]).toBe(String(response.body.length));
  }

  beforeAll(async () => {
    fixtureDir = await createIsolatedFixture(FIXTURE_SOURCE_DIR, "vinext-buffered-body-");
    fs.writeFileSync(path.join(fixtureDir, "package.json"), '{"private":true,"type":"module"}');
    const builder = await createBuilder({
      root: fixtureDir,
      configFile: false,
      plugins: [vinext({ appDir: fixtureDir })],
      logLevel: "silent",
    });
    await builder.buildApp();

    const { startProdServer } = await import("../packages/vinext/src/server/prod-server.js");
    ({ server } = await startProdServer({ port: 0, outDir: path.join(fixtureDir, "dist") }));
    const address = server.address();
    if (!address || typeof address !== "object") throw new Error("the server is not listening");
    port = address.port;
  }, 120_000);

  afterAll(() => {
    server?.close();
    removeIsolatedFixtureSync(fixtureDir);
  });

  // Next.js 16.2.7 answers a small body without compressing it on both routes.
  it.each(["/json", "/api/json"])(
    "sends %s with its length, compressed from 1024 bytes",
    async (route) => {
      const overhead = Buffer.byteLength(JSON.stringify({ é: "" }));
      for (const encoding of ["identity", "gzip", "br"]) {
        for (const size of [10, 1023 - overhead, 1024 - overhead, 5000]) {
          const response = await request(`${route}?size=${size}`, { encoding });
          expect(response.status).toBe(200);
          expect(decode(response)).toBe(JSON.stringify({ é: "x".repeat(size) }));
          expect(response.headers.vary).toContain("Accept-Encoding");
          if (encoding === "identity" || size + overhead < 1024) {
            expect(response.headers["content-encoding"]).toBeUndefined();
            expectWhole(response);
          } else {
            expect(response.headers["content-encoding"]).toBe(encoding);
            expect(response.headers["content-length"]).toBeUndefined();
          }
        }
      }
    },
  );

  it("sends a stored page and a stored route whole, each hit its own body", async () => {
    for (const [route, text] of [
      ["/", "cached page é"],
      ["/isr", '{"render":'],
    ]) {
      let first = await request(route);
      await vi.waitFor(async () => {
        first = await request(route);
        expect(first.headers["x-vinext-cache"]).toBe("HIT");
      });
      expect(first.body.toString()).toContain(text);
      expectWhole(first);

      const hits = await Promise.all([
        ...["identity", "gzip", "br"].map((encoding) => request(route, { encoding })),
        request(route),
      ]);
      for (const hit of hits) {
        expect(hit.headers["x-vinext-cache"]).toBe("HIT");
        expect(decode(hit)).toBe(first.body.toString());
      }
      expect(hits.map((hit) => hit.headers["content-encoding"])).toEqual([
        undefined,
        "gzip",
        "br",
        undefined,
      ]);
    }
  });

  it("keeps Set-Cookie order, draft mode and middleware headers", async () => {
    const session = await request("/session");
    expect(session.headers["x-added-by-middleware"]).toBe("1");
    expect(session.headers["cache-control"]).toBe(
      "private, no-cache, no-store, max-age=0, must-revalidate",
    );
    expect(session.headers["set-cookie"]?.map((cookie) => cookie.split("=")[0])).toEqual([
      "mw",
      "jar",
      "own",
      "raw",
      "__prerender_bypass",
    ]);
    expectWhole(session);

    const api = await request("/api/json");
    expect(api.headers["x-added-by-middleware"]).toBe("1");
    expect(api.headers["set-cookie"]).toEqual(["mw=1; Path=/", "b=2; Path=/", "a=1; Path=/"]);
    expectWhole(api);
  });

  it("answers HEAD without a body", async () => {
    for (const route of ["/", "/json", "/isr", "/session", "/api/json", "/api/end", "/api/write"]) {
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      try {
        const head = await request(route, { method: "HEAD", agent, encoding: "gzip" });
        expect(head.status).toBe(200);
        expect(head.body).toHaveLength(0);
        // Surplus bytes would break the next response on the connection.
        const next = await request("/json", { agent });
        expect(next.body.toString()).toBe(JSON.stringify({ é: "x".repeat(10) }));
      } finally {
        agent.destroy();
      }
    }
  });

  it.each([204, 304])("sends no body or body headers with a Pages API %i", async (status) => {
    const response = await request(`/api/${status}`);
    expect(response.status).toBe(status);
    expect(response.body).toHaveLength(0);
    expect(response.headers["content-length"]).toBeUndefined();
    expect(response.headers["content-type"]).toBeUndefined();
    expect(response.headers["set-cookie"]).toEqual(["b=2; Path=/", "a=1; Path=/"]);
  });

  it("streams a Pages API body written in parts", async () => {
    const response = await request("/api/write");
    expect(response.headers["transfer-encoding"]).toBe("chunked");
    expect(response.body.toString()).toBe("xxxxxxxxxxtail");
  });

  it.each(["/bytes", "/api/reused-buffer"])(
    "sends %s as it was when the handler ended the response",
    async (route) => {
      for (const encoding of ["identity", "gzip"]) {
        expect(decode(await request(route, { encoding }))).toBe("a".repeat(3000));
      }
    },
  );

  it("runs after() and waitUntil() work once the response is sent", async () => {
    for (const form of ["callback", "nested", "waitUntil"]) {
      const response = await request(`/after?form=${form}`);
      expect(response.body.toString()).toBe(JSON.stringify({ form }));
      const events: unknown[] = [];
      await vi.waitFor(async () => {
        events.push(...JSON.parse((await request("/after")).body.toString()));
        expect(events).toEqual(["handler", form]);
      });
    }
  });

  // As in Next.js, where the response has already ended.
  it("answers a Pages API route that fails after its response", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await request("/api/late-error?size=3000");
      expect(response.status).toBe(200);
      expect(response.body.toString()).toBe(JSON.stringify({ é: "x".repeat(3000) }));
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());
    } finally {
      consoleError.mockRestore();
    }
  });

  it("never sends one response object to two requests", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const responses = [await request("/shared"), await request("/shared")];
      expect(responses.map(({ status }) => status)).toEqual([200, 500]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("survives clients that leave in the middle of a body", async () => {
    const size = 20_000_000;
    for (const encoding of ["identity", "gzip"]) {
      for (const route of ["/json", "/api/json"]) {
        await new Promise<void>((resolve, reject) => {
          const socket = net.connect(port, "127.0.0.1", () => {
            socket.write(
              `GET ${route}?size=${size} HTTP/1.1\r\nHost: localhost\r\nAccept-Encoding: ${encoding}\r\n\r\n`,
            );
          });
          socket.once("data", () => socket.destroy());
          socket.once("close", () => resolve());
          socket.once("error", reject);
        });
      }
    }
    const response = await request("/json");
    expect(response.body.toString()).toBe(JSON.stringify({ é: "x".repeat(10) }));
  });
});
