/**
 * Bodies that are complete when their handler returns, such as those of
 * `NextResponse.json()` and a Pages API route's `res.json()`, reach the
 * runtime as they are through the Response Store adapter too, so it sends them
 * with a `Content-Length`. The request stage wraps any other body in a
 * JavaScript stream to see it close, and the runtime sends that one chunked.
 *
 * Runs inside the actual Workers runtime (wrangler's workerd): the framing is
 * the runtime's own, and doesn't show on an in-memory Response. Without a cache
 * adapter, tests/after-response-close-worker.test.ts covers the same bodies.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createBuilder } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import vinext from "../packages/vinext/src/index.js";
import { responseStoreAdapter } from "../packages/cloudflare/src/cache/response-store-adapter.js";
import {
  createIsolatedFixture,
  removeIsolatedFixture,
  startWorkerdWorker,
  type WorkerdWorker,
} from "./helpers.js";

const CF_APP_FIXTURE_DIR = path.resolve(import.meta.dirname, "./fixtures/cf-app-basic");

type CloudflarePluginFactory = (options: {
  configPath: string;
  viteEnvironment: { name: string; childEnvironments: string[] };
}) => import("vite").Plugin;

const ROUTES: Record<string, string> = {
  "force-dynamic": `
import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
export const GET = () => NextResponse.json({ é: "force-dynamic" });
`,
  stored: `
import { NextResponse } from "next/server";
export const revalidate = 60;
export const GET = () => NextResponse.json({ é: "stored" });
`,
  after: `
import { after, NextResponse } from "next/server";
export const dynamic = "force-dynamic";
let callbacks = 0;
export const GET = () => {
  const response = NextResponse.json({ callbacks });
  after(() => { callbacks++; });
  return response;
};
`,
  streamed: `
export const dynamic = "force-dynamic";
export const GET = () => new Response(new Blob(["streamed"]).stream());
`,
};

describe("complete bodies through the Response Store on the Workers runtime", () => {
  let root = "";
  let worker: WorkerdWorker | undefined;

  beforeAll(async () => {
    root = await createIsolatedFixture(
      CF_APP_FIXTURE_DIR,
      "vinext-response-store-buffered-body-",
      undefined,
      path.join(CF_APP_FIXTURE_DIR, "node_modules"),
    );
    for (const [name, source] of Object.entries(ROUTES)) {
      await fs.mkdir(path.join(root, "app/api/buffered-body", name), { recursive: true });
      await fs.writeFile(path.join(root, "app/api/buffered-body", name, "route.ts"), source);
    }
    const { cloudflare } = (await import(
      pathToFileURL(path.join(root, "node_modules/@cloudflare/vite-plugin/dist/index.mjs")).href
    )) as { cloudflare: CloudflarePluginFactory };
    const builder = await createBuilder({
      root,
      configFile: false,
      plugins: [
        vinext({ appDir: root, cache: responseStoreAdapter({ mode: "self-contained" }) }),
        cloudflare({
          configPath: path.join(root, "wrangler.response-store.jsonc"),
          viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        }),
      ],
      logLevel: "silent",
    });
    await builder.buildApp();
    worker = await startWorkerdWorker(root, path.join(root, "dist/server/wrangler.json"));
  }, 180_000);

  afterAll(async () => {
    await worker?.teardown();
    if (root) await removeIsolatedFixture(root);
  });

  /** Request a path, asking for no compression, which would drop the length. */
  async function request(pathname: string) {
    const response = await fetch(`${worker?.baseUrl}${pathname}`, {
      headers: { "accept-encoding": "identity" },
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    return {
      body,
      cache: response.headers.get("x-vinext-cache"),
      hasLength:
        response.headers.get("content-length") === String(new TextEncoder().encode(body).length),
      isChunked: response.headers.get("transfer-encoding") === "chunked",
    };
  }

  it.each([
    ["a Route Handler that is never stored", "/api/buffered-body/force-dynamic", "force-dynamic"],
    ["a Route Handler whose response is refused", "/api/hello", "true"],
    ["a Pages API route", "/api/ping", "true"],
  ])(
    "sends the body of %s with its length",
    async (_name, pathname, text) => {
      // The first refusal ends the lookups, so the next answer takes another way.
      for (let visit = 0; visit < 2; visit++) {
        const answer = await request(pathname);
        expect(answer).toMatchObject({ cache: "BYPASS", hasLength: true, isChunked: false });
        expect(answer.body).toContain(text);
      }
    },
    30_000,
  );

  it("sends a stored Route Handler's body with its length, on the miss as on a hit", async () => {
    for (const cache of ["MISS", "HIT"]) {
      expect(await request("/api/buffered-body/stored")).toEqual({
        body: '{"é":"stored"}',
        cache,
        hasLength: true,
        isChunked: false,
      });
    }
  }, 30_000);

  it("still runs after() once a complete body closes", async () => {
    // Its body is wrapped to see it close, so it is sent chunked.
    const answer = { cache: "BYPASS", hasLength: false, isChunked: true };
    expect(await request("/api/buffered-body/after")).toEqual({
      ...answer,
      body: '{"callbacks":0}',
    });
    await expect
      .poll(() => request("/api/buffered-body/after"), { timeout: 10_000 })
      .toMatchObject({ ...answer, body: expect.stringMatching(/"callbacks":[1-9]/) });
  }, 30_000);

  it("sends a body that a stream produces chunked", async () => {
    expect(await request("/api/buffered-body/streamed")).toMatchObject({
      body: "streamed",
      hasLength: false,
      isChunked: true,
    });
  }, 30_000);
});
