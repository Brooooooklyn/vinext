/**
 * With `VINEXT_EXPERIMENT_EAGER`, a page lookup that waits too long loads the
 * modules a render would need. Evaluating them blocks the isolate, so a stored
 * page whose lookup was answered meanwhile must be sent before the next module
 * evaluates.
 *
 * Whether it is depends on the order in which workerd's event loop runs a due
 * timer and delivers a subrequest's response. Node's order differs, so only the
 * real Workers runtime shows it.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

const VINEXT_SRC = path.resolve(import.meta.dirname, "../packages/vinext/src");
const ADAPTER = path.resolve(
  import.meta.dirname,
  "../packages/cloudflare/src/cache/response-store-adapter.worker.ts",
);
const requireFromCloudflare = createRequire(
  path.resolve(import.meta.dirname, "../packages/cloudflare/package.json"),
);

type WorkerModule = { contents: string; path: string; type: "ESModule" };

type MiniflareInstance = {
  dispatchFetch(url: string): Promise<Response>;
  dispose(): Promise<void>;
};

const MODULES: Record<string, string> = {
  "virtual:worker": `
import { createVinextResponseStoreHandler } from ${JSON.stringify(ADAPTER)};
let store;
const handler = createVinextResponseStoreHandler({ fetch: (request) => store.fetch(request) });
export default {
  fetch(request, env, ctx) {
    store = env.STORE;
    globalThis.clockStandsStill = env.CLOCK_STANDS_STILL;
    return handler.fetch(request, env, ctx);
  },
};
`,
  "virtual:vinext-request-stage": `
export const handleRequestStage = (request, env, ctx, dispatchResponseStage) =>
  dispatchResponseStage(request, { isRscRequest: false, kind: "app-page" }, { cache: "shared" });
`,
  // Evaluates for some hundred milliseconds, as a large app's stage does.
  "virtual:vinext-response-stage": `
console.log("response stage evaluates");
const start = Date.now();
let work = 0;
for (let i = 0; i < 1e8; i++) work = (work * 31 + i) | 0;
globalThis.work = work;
if (globalThis.clockStandsStill) {
  const blockedMs = Date.now() - start;
  const setTimer = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms = 0) => setTimer(callback, Math.max(0, ms - blockedMs));
}
console.log("response stage evaluated");
export const handleResponseStage = async () =>
  new Response("rendered", { headers: { "Cache-Control": "no-store" } });
export const preloadRenderer = async () => console.log("renderer loads");
`,
};

/** Bundle the adapter with stand-ins for the stages, each stage in its own chunk. */
async function bundleWorker(): Promise<WorkerModule[]> {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    define: { "process.env.__VINEXT_EAGER_STAGES": JSON.stringify("request") },
    plugins: [
      {
        name: "worker-modules",
        enforce: "pre",
        resolveId: (id) => (id in MODULES ? `\0${id}` : undefined),
        load: (id) => MODULES[id.slice(1)],
      },
    ],
    resolve: {
      alias: {
        "vinext/internal": VINEXT_SRC,
        "vinext/server": path.join(VINEXT_SRC, "server"),
        "vinext/shims": path.join(VINEXT_SRC, "shims"),
      },
    },
    ssr: { noExternal: true, target: "webworker" },
    build: {
      ssr: true,
      write: false,
      minify: false,
      rollupOptions: {
        input: { worker: "virtual:worker" },
        external: [/^node:/, /^cloudflare:/],
        output: { chunkFileNames: "[name]-[hash].js", entryFileNames: "[name].js" },
      },
    },
  });
  const chunks = (Array.isArray(result) ? result : [result])
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((item) => item.type === "chunk")
    // workerd runs the first module.
    .sort((a, b) => Number(b.isEntry) - Number(a.isEntry));
  return chunks.map((chunk) => ({ contents: chunk.code, path: chunk.fileName, type: "ESModule" }));
}

describe("eager stages on the Cloudflare Workers runtime", () => {
  let modules: WorkerModule[] = [];
  let isolate: MiniflareInstance | undefined;

  beforeAll(async () => {
    modules = await bundleWorker();
  }, 120_000);

  afterEach(async () => {
    await isolate?.dispose();
    isolate = undefined;
  });

  /** Request a page in a new isolate whose lookup is answered after `event`. */
  async function requestPage(
    answer: { after: string; response: () => Response },
    { clockStandsStill = false, compatibilityFlags = [] as string[] } = {},
  ) {
    const events: string[] = [];
    const { Miniflare } = (await import(
      pathToFileURL(requireFromCloudflare.resolve("miniflare")).href
    )) as { Miniflare: new (options: object) => MiniflareInstance };
    isolate = new Miniflare({
      bindings: { CLOCK_STANDS_STILL: clockStandsStill },
      cf: false,
      compatibilityDate: "2026-07-07",
      compatibilityFlags: ["nodejs_compat", ...compatibilityFlags],
      // workerd writes a log line at once, even while a module blocks the isolate.
      handleStructuredLogs: ({ message }: { message: string }) => {
        events.push(message);
      },
      modules,
      serviceBindings: {
        STORE: async () => {
          await vi.waitFor(() => expect(events).toContain(answer.after), {
            interval: 1,
            timeout: 20_000,
          });
          events.push("lookup answered");
          return answer.response();
        },
      },
    });
    const response = await isolate.dispatchFetch("http://worker/page");
    const body = await response.text();
    // Long enough for a load that wasn't canceled to show up.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { body, events };
  }

  const registries = [
    { compatibilityFlags: [], registry: "legacy" },
    { compatibilityFlags: ["new_module_registry"], registry: "new" },
  ];

  it.each(
    registries.flatMap((options) => [
      { ...options, clock: "advances", clockStandsStill: false },
      // Workers counts a timer from when the isolate was entered, because the
      // clock stands still while code runs. A timer set after a long evaluation
      // is then due at once. workerd's own clock advances.
      { ...options, clock: "stands still", clockStandsStill: true },
    ]),
  )(
    "sends a stored page that was answered while the stage evaluated ($registry registry, clock $clock)",
    async (options) => {
      const { body, events } = await requestPage(
        {
          after: "response stage evaluates",
          response: () =>
            new Response("stored", { headers: { "Cache-Control": "public, max-age=60" } }),
        },
        options,
      );

      expect(body).toBe("stored");
      expect(events).toEqual([
        "response stage evaluates",
        "lookup answered",
        "response stage evaluated",
      ]);
    },
    60_000,
  );

  it.each(registries)(
    "loads the renderer while a slow lookup waits ($registry registry)",
    async (options) => {
      const { body, events } = await requestPage(
        {
          after: "renderer loads",
          response: () =>
            new Response(null, { headers: { "X-Workers-Response-Store": "MISS" }, status: 404 }),
        },
        options,
      );

      expect(body).toBe("rendered");
      expect(events).toEqual([
        "response stage evaluates",
        "response stage evaluated",
        "renderer loads",
        "lookup answered",
      ]);
    },
    60_000,
  );
});
