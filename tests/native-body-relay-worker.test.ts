/**
 * A Route Handler that passes on another server's body, on the Workers runtime:
 * the runtime relays the body itself (server/native-body-relay.ts), and what
 * the client, the `after()` callbacks and the other server see stays the same.
 */
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createBuilder } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import vinext from "../packages/vinext/src/index.js";
import { responseStoreAdapter } from "../packages/cloudflare/src/cache/response-store-adapter.js";
import {
  createIsolatedFixture,
  removeIsolatedFixture,
  startWorkerdWorker,
  type WorkerdWorker,
} from "./helpers.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "./fixtures/cf-app-basic");

type CloudflarePluginFactory = (options: {
  viteEnvironment: { name: string; childEnvironments: string[] };
}) => import("vite").Plugin;

type MiniflareInstance = { dispose(): Promise<void>; ready: Promise<URL> };

// Deployed builds load vinext's Workers tracing with the Worker's entry. This
// one doesn't, because it takes the entry from the built package.
const ROUTE = `import "vinext/internal/server/cloudflare-workers-tracing";
import { after } from "next/server";

const state = (globalThis.__relay ??= { events: {}, reads: 0 });
if (!state.read) {
  // Counts the chunks that JavaScript reads.
  const { prototype } = ReadableStreamDefaultReader;
  state.read = prototype.read;
  prototype.read = function () {
    state.reads++;
    return state.read.call(this);
  };
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (searchParams.has("events")) return Response.json(state.events[id] ?? []);
  const events = (state.events[id] = []);
  const readsBefore = state.reads;
  const note = (name) => events.push(name + " after " + (state.reads - readsBefore) + " reads");
  if (searchParams.has("after")) after(() => void note("after()"));
  request.signal.addEventListener("abort", () => void note("abort"));
  const answer = await fetch(searchParams.get("upstream"), { cache: "no-store" });
  events.push("sent");
  if (searchParams.has("late-after")) setTimeout(() => after(() => void note("after()")), 20);
  return new Response(answer.body, { headers: { "x-route": "1" } });
}
`;

describe("relaying another server's body on the Cloudflare Workers runtime", () => {
  const roots: string[] = [];
  const workers: MiniflareInstance[] = [];
  const upstreamClosed = new Set<string>();
  let upstream: http.Server;
  let upstreamUrl = "";
  let lastId = 0;

  async function buildApp(
    files: Record<string, string>,
    main: string,
    options: { cache?: ReturnType<typeof responseStoreAdapter>; config?: object } = {},
  ): Promise<string> {
    const root = await createIsolatedFixture(
      FIXTURE_DIR,
      "vinext-native-body-relay-worker-",
      (src) => src === FIXTURE_DIR,
      path.join(FIXTURE_DIR, "node_modules"),
    );
    roots.push(root);
    const contents: Record<string, string> = {
      ...files,
      "app/layout.jsx": `export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}
`,
      "app/relay/route.js": ROUTE,
      "package.json": JSON.stringify({ name: "native-body-relay", type: "module" }),
      "wrangler.jsonc": JSON.stringify({
        name: "native-body-relay",
        compatibility_date: "2026-04-01",
        compatibility_flags: [
          "nodejs_compat",
          "enable_request_signal",
          "spec_compliant_dispatch_exceptions",
        ],
        main,
        assets: { not_found_handling: "none", binding: "ASSETS" },
        ...options.config,
      }),
    };
    for (const [name, content] of Object.entries(contents)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), content);
    }
    const plugin = path.join(root, "node_modules/@cloudflare/vite-plugin/dist/index.mjs");
    const { cloudflare } = (await import(pathToFileURL(plugin).href)) as {
      cloudflare: CloudflarePluginFactory;
    };
    const builder = await createBuilder({
      root,
      configFile: false,
      plugins: [
        vinext({ appDir: root, cache: options.cache }),
        cloudflare({ viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] } }),
      ],
      logLevel: "silent",
    });
    await builder.buildApp();
    return root;
  }

  async function startApp(root: string, bindings: object = {}): Promise<string> {
    // Miniflare rather than wrangler, which traces every request.
    const require = createRequire(
      await fs.realpath(path.join(root, "node_modules/wrangler/package.json")),
    );
    const { Miniflare, convertV4MiniflareOptions } = (await import(
      pathToFileURL(require.resolve("miniflare")).href
    )) as {
      Miniflare: new (options: unknown) => MiniflareInstance;
      convertV4MiniflareOptions: (options: Record<string, unknown>) => unknown;
    };
    const dist = path.join(root, "dist/server");
    const config = JSON.parse(await fs.readFile(path.join(dist, "wrangler.json"), "utf8")) as {
      compatibility_date: string;
      compatibility_flags: string[];
    };
    const files = (await fs.readdir(dist, { recursive: true })).filter(
      (file) => file.endsWith(".js") && file !== "index.js",
    );
    const worker = new Miniflare(
      convertV4MiniflareOptions({
        cf: false,
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        modules: ["index.js", ...files].map((file) => ({
          type: "ESModule",
          path: path.join(dist, file),
        })),
        modulesRoot: dist,
        ...bindings,
      }),
    );
    workers.push(worker);
    return (await worker.ready).origin;
  }

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      const { pathname, searchParams } = new URL(req.url!, "http://upstream");
      res.on("close", () => upstreamClosed.add(searchParams.get("id")!));
      res.writeHead(200, { "content-type": "text/plain" });
      const chunks = pathname === "/busy" ? Array(400).fill("a".repeat(200)) : ["a", "b", "c"];
      const timer = setInterval(() => {
        const chunk = chunks.shift();
        if (chunk) return void res.write(chunk);
        clearInterval(timer);
        if (pathname === "/broken") res.destroy();
        else if (pathname !== "/silent") res.end();
      }, 25);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const worker of workers) await worker.dispose();
    for (const root of roots) await removeIsolatedFixture(root);
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });

  function request(baseUrl: string, kind: string, option = "") {
    const id = String(++lastId);
    const answer = encodeURIComponent(`${upstreamUrl}/${kind}?id=${id}`);
    return {
      id,
      url: `${baseUrl}/relay?id=${id}&upstream=${answer}&${option}`,
      events: async () =>
        (await (await fetch(`${baseUrl}/relay?id=${id}&events`)).json()) as string[],
    };
  }

  function leaveAfterFirstChunk(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const client = http.get(url, (res) => {
        res.on("error", () => {});
        res.once("data", () => {
          client.destroy();
          resolve();
        });
      });
      client.once("error", reject);
    });
  }

  describe.each([
    { name: "as the Worker's own entry", options: {}, bindings: {} },
    {
      name: "as the Worker's own entry, behind the Response Store",
      options: {
        cache: responseStoreAdapter({ mode: "self-contained" }),
        config: {
          exports: {
            default: { type: "worker", cache: { enabled: false } },
            ResponseStoreBinding: { type: "worker", cache: { enabled: true } },
          },
          r2_buckets: [{ binding: "CACHE_BODIES", bucket_name: "native-body-relay" }],
          durable_objects: {
            bindings: [{ name: "CACHE_METADATA", class_name: "CacheMetadata" }],
          },
          migrations: [{ tag: "v1", new_sqlite_classes: ["CacheMetadata"] }],
          version_metadata: { binding: "CF_VERSION_METADATA" },
        },
      },
      bindings: {
        r2Buckets: ["CACHE_BODIES"],
        durableObjects: { CACHE_METADATA: { className: "CacheMetadata", useSQLite: true } },
        versionMetadata: "CF_VERSION_METADATA",
      },
    },
  ])("$name", ({ bindings, options }) => {
    let baseUrl = "";
    beforeAll(async () => {
      const root = await buildApp({}, "vinext/server/fetch-handler", options);
      baseUrl = await startApp(root, bindings);
    }, 180_000);

    it("sends the body without reading it in JavaScript", async () => {
      const { events, url } = request(baseUrl, "ok", "late-after");
      const response = await fetch(url);
      expect(response.headers.get("x-route")).toBe("1");
      expect(await response.text()).toBe("abc");
      // Registered while the body was sent, the callback waited for its end.
      await vi.waitFor(async () => {
        expect(await events()).toEqual(["sent", "after() after 0 reads"]);
      });
    });

    it("reads the body when an after() callback waits for its end", async () => {
      const { events, url } = request(baseUrl, "ok", "after");
      expect(await (await fetch(url)).text()).toBe("abc");
      await vi.waitFor(async () => {
        expect(await events()).toEqual(["sent", expect.stringMatching(/^after\(\) after [1-9]/)]);
      });
    });

    it("breaks the body when the other server's connection breaks", async () => {
      const { url } = request(baseUrl, "broken");
      const response = await fetch(url);
      expect(response.status).toBe(200);
      await expect(response.text()).rejects.toThrow();
    });

    it("closes the other server's connection when the client leaves", async () => {
      const { events, id, url } = request(baseUrl, "silent");
      await leaveAfterFirstChunk(url);
      await vi.waitFor(() => expect(upstreamClosed.has(id)).toBe(true));
      expect(await events()).toEqual(["sent", "abort after 0 reads"]);
    });

    it("runs the after() callbacks when the client leaves a busy stream", async () => {
      const { events, id, url } = request(baseUrl, "busy", "late-after");
      await leaveAfterFirstChunk(url);
      await vi.waitFor(() => expect(upstreamClosed.has(id)).toBe(true));
      await vi.waitFor(async () => {
        expect(await events()).toEqual(["sent", "abort after 0 reads", "after() after 0 reads"]);
      });
    });
  });

  // wrangler traces every request, as Cloudflare does with observability on.
  describe("for traced requests", () => {
    let baseUrl = "";
    let worker: WorkerdWorker | undefined;
    beforeAll(async () => {
      const root = await buildApp({}, "vinext/server/fetch-handler");
      worker = await startWorkerdWorker(root, path.join(root, "dist/server/wrangler.json"));
      baseUrl = worker.baseUrl;
    }, 180_000);
    afterAll(() => worker?.teardown());

    it("reads only the first chunk in JavaScript", async () => {
      const { events, url } = request(baseUrl, "ok", "late-after");
      expect(await (await fetch(url)).text()).toBe("abc");
      await vi.waitFor(async () => {
        expect(await events()).toEqual(["sent", "after() after 1 reads"]);
      });
    });

    it("breaks the body when the other server's connection breaks", async () => {
      const { url } = request(baseUrl, "broken");
      await expect((await fetch(url)).text()).rejects.toThrow();
    });

    it("closes the other server's connection when the client leaves", async () => {
      const { events, id, url } = request(baseUrl, "silent");
      await leaveAfterFirstChunk(url);
      await vi.waitFor(() => expect(upstreamClosed.has(id)).toBe(true));
      expect(await events()).toEqual(["sent", "abort after 1 reads"]);
    });

    it("runs the after() callbacks when the client leaves a busy stream", async () => {
      const { events, id, url } = request(baseUrl, "busy", "late-after");
      await leaveAfterFirstChunk(url);
      await vi.waitFor(() => expect(upstreamClosed.has(id)).toBe(true));
      await vi.waitFor(async () => {
        expect(await events()).toEqual(["sent", "abort after 1 reads", "after() after 1 reads"]);
      });
    });
  });

  it("reads the body when a custom Worker calls vinext", async () => {
    const root = await buildApp(
      {
        "worker/index.js": `import handler from "vinext/server/fetch-handler";
export default { fetch: (request, env, ctx) => handler.fetch(request, env, ctx) };
`,
      },
      "./worker/index.js",
    );
    const baseUrl = await startApp(root);
    const { events, url } = request(baseUrl, "ok", "late-after");
    expect(await (await fetch(url)).text()).toBe("abc");
    await vi.waitFor(async () => {
      expect(await events()).toEqual(["sent", expect.stringMatching(/^after\(\) after [1-9]/)]);
    });
  }, 180_000);
});
