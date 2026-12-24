// What capture.mjs and browsercheck.mjs share: the backends, a browser, and the CDN of next-vercel-fn.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { run, sleep } from "./lib.mjs";
import { NODE_BIN, PROJECTS, startTarget } from "./targets.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const BACKEND = path.resolve(import.meta.dirname, "../backend");

export const launchBrowser = () => chromium.launch();

/** Starts the mock backend on its usual port, and Postgres with pgbouncer if `database` is set. */
export async function startBackends({ database = false } = {}) {
  const url = "http://127.0.0.1:9100";
  const healthy = () =>
    fetch(`${url}/healthz`).then(
      (response) => response.ok,
      () => false,
    );
  if (await healthy()) throw new Error("Port 9100 is already in use");
  const child = spawn(NODE_BIN, [path.join(BACKEND, "server.mjs")], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { PATH: process.env.PATH, PORT: "9100", NODE_ENV: "production" },
  });
  process.on("exit", () => child.kill());
  while (!(await healthy())) {
    if (child.exitCode !== null) throw new Error("The mock backend did not start");
    await sleep(50);
  }
  if (database) await run("bash", [path.join(BACKEND, "pg.sh"), "start"]);
  return {
    url,
    /** Upstream calls since the last reset. */
    stats: () => fetch(`${url}/__stats`).then((response) => response.json()),
    reset: () => fetch(`${url}/__reset`, { method: "POST" }),
    async stop() {
      child.kill();
      if (database) await run("bash", [path.join(BACKEND, "pg.sh"), "stop"]);
    },
  };
}

/**
 * Starts a target for a browser. On next-vercel-fn, a proxy on the port answers what Vercel's CDN
 * would, and passes everything else to the functions.
 */
export async function startForBrowser(target, { port }) {
  if (target !== "next-vercel-fn") return startTarget(target, { port, cpu: "0-3" });
  const functions = await startTarget(target, { port: port + 1, cpu: "0-3" });
  const cdn = await startCdn(port, functions.port);
  return {
    ...functions,
    port,
    async stop() {
      cdn.closeAllConnections();
      await new Promise((resolve) => cdn.close(resolve));
      await functions.stop();
    },
  };
}

const TYPES = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".html": "text/html; charset=utf-8",
  ".rsc": "text/x-component",
  ".ico": "image/x-icon",
};

/**
 * vercel-launcher.cjs answers 501 for what never reaches a function on Vercel, and names it. This
 * sends that file from the build output instead. The host header stays the browser's, because
 * Next.js compares it with the origin of a Server Action.
 */
async function startCdn(port, functionsPort) {
  const output = path.join(PROJECTS["next-vercel-fn"], ".vercel/output");
  const server = http.createServer((req, res) => {
    const pass = (headers, onNotServed) => {
      const { method, url } = req;
      const upstream = http.request(
        { host: "127.0.0.1", port: functionsPort, method, path: url, headers, agent: false },
        (response) => {
          if (response.statusCode !== 501) {
            res.writeHead(response.statusCode, response.rawHeaders);
            response.pipe(res);
            return;
          }
          let reason = "";
          response.setEncoding("utf8").on("data", (chunk) => (reason += chunk));
          response.on("end", () => onNotServed(reason));
        },
      );
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    };
    pass(req.rawHeaders, (reason) => {
      const { bypassToken, status, headers, body } = fromBuildOutput(output, reason);
      if (!bypassToken) return res.writeHead(status, headers).end(body);
      // An ISR page that the build did not make: the CDN has the function make it.
      pass([...req.rawHeaders, "x-prerender-revalidate", bypassToken], (again) => {
        res.writeHead(500).end(again);
      });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject).listen(port, "127.0.0.1", resolve);
  });
  return server;
}

/** `reason` is the launcher's answer: "... does not serve static files (_next/static/a.js)." */
function fromBuildOutput(output, reason) {
  const [, kind, name] = reason.match(/serve (static|prerendered)[^(]*\((.+)\)/) ?? [];
  if (!kind) throw new Error(reason);
  let status = 200;
  let headers = {};
  let file = path.join(output, "static", name);
  if (kind === "prerendered") {
    const page = path.join(output, "functions", name === "/" ? "index" : name);
    const config = JSON.parse(fs.readFileSync(`${page}.prerender-config.json`, "utf8"));
    if (!config.fallback) return { bypassToken: config.bypassToken };
    status = config.initialStatus ?? 200;
    headers = config.initialHeaders ?? {};
    file = path.join(path.dirname(page), path.basename(config.fallback.fsPath));
  } else if (name === "the static 404 page") {
    return { status: 404, headers: {}, body: "Not found" };
  }
  const type = TYPES[path.extname(file)] ?? "application/octet-stream";
  return { status, headers: { "content-type": type, ...headers }, body: fs.readFileSync(file) };
}
