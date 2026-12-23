#!/usr/bin/env node
/**
 * Process start to first complete response, on one core with a warm page cache.
 * Rows: every target for three routes, plus a bare hello-world on each runtime so runtime boot can be told apart
 * from application start-up. node coldstart.mjs [--n=15] [--node=...] [--compile-cache]
 * [--targets=vinext-workerd,next-node] [--out=name.json]
 * --compile-cache gives the Node.js targets a filled NODE_COMPILE_CACHE, as Vercel's bytecode cache does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startTarget, TARGETS, WORKERD, NODE_BIN } from "./targets.mjs";
import { median, rssMb, sleep } from "./lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const N = Number(process.argv.find((a) => a.startsWith("--n="))?.slice(4) ?? 15);
const node = process.argv.find((a) => a.startsWith("--node="))?.slice(7) ?? NODE_BIN;
const PORT = 8400;
const targets =
  process.argv
    .find((a) => a.startsWith("--targets="))
    ?.slice(10)
    .split(",") ?? TARGETS;
const cacheDir = process.argv.includes("--compile-cache")
  ? join(root, "results", ".compile-cache")
  : null;
const get = (path) =>
  new Promise((resolve, reject) => {
    const q = http.get({ host: "127.0.0.1", port: PORT, path, agent: false }, (r) => {
      let first;
      r.once("data", () => (first = performance.now()));
      r.resume();
      r.on("end", () =>
        resolve({
          status: r.statusCode,
          first: first ?? performance.now(),
          end: performance.now(),
        }),
      );
    });
    q.on("error", reject);
  });

/** Poll every millisecond from spawn; returns ms from spawn to the end of the first response. */
async function firstResponse(t0, path) {
  for (;;) {
    try {
      const r = await get(path);
      return { ms: r.end - t0, ttfb: r.first - t0, status: r.status };
    } catch {
      if (performance.now() - t0 > 30_000) throw new Error("no response");
      await sleep(1);
    }
  }
}

const tmp = join(root, "results", ".hello");
mkdirSync(tmp, { recursive: true });
writeFileSync(
  join(tmp, "hello.cjs"),
  `require("http").createServer((q,r)=>r.end("ok")).listen(${PORT},"127.0.0.1")`,
);
writeFileSync(join(tmp, "hello.js"), `export default { fetch() { return new Response("ok"); } }`);
writeFileSync(
  join(tmp, "hello.capnp"),
  `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = ( services = [(name = "main", worker = (modules = [(name = "w", esModule = embed "hello.js")], compatibilityDate = "2026-12-01"))],
  sockets = [(name = "http", address = "127.0.0.1:${PORT}", http = (), service = "main")] );`,
);
const hello = {
  "hello-node": () =>
    spawn("taskset", ["-c", "1", node, join(tmp, "hello.cjs")], { stdio: "ignore" }),
  "hello-workerd": () =>
    spawn("taskset", ["-c", "1", WORKERD, "serve", join(tmp, "hello.capnp")], { stdio: "ignore" }),
};
const backend = spawn(
  "taskset",
  ["-c", "3", process.execPath, join(root, "backend", "server.mjs")],
  { stdio: "ignore", env: { ...process.env, PORT: "9100" } },
);
await sleep(800);
const PATHS = {
  "api-json": "/api/products?limit=50&q=shoe",
  "product-ssr": "/products/42",
  listing: "/category/shoes?page=2&sort=price",
};
const out = {};
const push = (k, v) => (out[k] ??= []).push(v);
try {
  for (let i = -1; i < N; i++) {
    // the first pass warms the page cache and is discarded
    for (const [id, start] of Object.entries(hello)) {
      const t0 = performance.now(),
        p = start();
      const r = await firstResponse(t0, "/");
      if (i >= 0) push(`${id}|/`, { ...r, rss: rssMb(p.pid) });
      const gone = new Promise((r2) => p.on("exit", r2));
      p.kill("SIGKILL");
      await gone;
    }
    for (const t of targets)
      for (const [sid, path] of Object.entries(PATHS)) {
        const t0 = performance.now();
        const srv = await startTarget(t, {
          port: PORT,
          cpu: 1,
          nodeBin: node,
          noWait: true,
          env: cacheDir && !t.endsWith("workerd") ? { NODE_COMPILE_CACHE: join(cacheDir, t) } : {},
        });
        const r = await firstResponse(t0, path);
        const second = performance.now();
        await get(path);
        const secondMs = performance.now() - second;
        // Node.js writes the compile cache when it exits normally, which these servers do not always do.
        if (cacheDir && i < 0) await sleep(1500);
        if (i >= 0) push(`${t}|${sid}`, { ...r, secondMs, rss: rssMb(srv.pid) });
        await srv.stop();
      }
  }
} finally {
  backend.kill();
}
const rows = Object.entries(out).map(([k, v]) => {
  const [target, scenario] = k.split("|"),
    ms = v.map((x) => x.ms).sort((a, b) => a - b);
  return {
    target,
    scenario,
    n: v.length,
    medianMs: median(ms),
    minMs: ms[0],
    maxMs: ms.at(-1),
    p90Ms: ms[Math.floor(ms.length * 0.9)],
    ttfbMs: median(v.map((x) => x.ttfb)),
    secondMs: v[0].secondMs == null ? null : median(v.map((x) => x.secondMs)),
    rssMb: median(v.map((x) => x.rss)),
    status: [...new Set(v.map((x) => x.status))],
  };
});
writeFileSync(
  join(
    root,
    "results",
    process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? "coldstart.json",
  ),
  JSON.stringify(rows, null, 2) + "\n",
);
console.table(rows.map((r) => ({ ...r, status: r.status.join() })));
