#!/usr/bin/env node
// Records the requests that each framework's own client code sends. Run it after every build,
// because action ids, router state and chunk names belong to one build.
//
//   node harness/capture.mjs [--targets=next-node,...]
//
// Writes captured/<target>.json, a list of { scenario, method, path, headers, body (base64) }:
//
//   rsc-nav         from a click on the <Link> to the listing on the landing page: the navigation
//                   itself, not a prefetch
//   server-action   from the first click on an "Add to cart" button on that listing, without a cart
//   static-js       of the chunks that the pages in CHUNK_PAGES load, the one closest to 45 KB, so
//                   that the targets send about the same number of bytes
//
// captured/prefetches.json has the requests that the router sends by itself in each step. They are
// no scenario, but they are load that a real visit causes.
import fs from "node:fs";
import path from "node:path";
import { launchBrowser, startBackends, startForBrowser } from "./browser.mjs";
import { sleep } from "./lib.mjs";
import { TARGETS } from "./targets.mjs";

const PORT = 8600;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const LISTING = "/category/shoes?page=2&sort=price";
const CHUNK_PAGES = ["/", LISTING, "/products/42", "/blog/hello-world", "/legacy/products/42"];
const CHUNK_BYTES = 45_000;
const DIRECTORY = path.join(import.meta.dirname, "captured");

const only = process.argv.find((arg) => arg.startsWith("--targets="))?.slice("--targets=".length);
const targets = only ? only.split(",") : TARGETS;

/** Without what belongs to the connection. */
async function record(scenario, request) {
  const headers = {};
  for (const [name, value] of Object.entries(await request.allHeaders())) {
    if (!name.startsWith(":") && !/^(host|connection|content-length)$/.test(name))
      headers[name] = value;
  }
  const { pathname, search } = new URL(request.url());
  return {
    scenario,
    method: request.method(),
    path: pathname + search,
    headers,
    body: request.postDataBuffer()?.toString("base64"),
  };
}

const isPrefetch = (request) => "next-router-prefetch" in request.headers();
const isRsc = (request) => "rsc" in request.headers();

/** The path of a request without the token that only depends on its headers. */
const page = (request) => {
  const url = new URL(request.url());
  url.searchParams.delete("_rsc");
  return url.pathname + url.search;
};

function exactlyOne(requests, what) {
  if (requests.length !== 1) throw new Error(`${requests.length} requests for ${what}, expected 1`);
  return requests[0];
}

async function capture(browser, target) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tab = await context.newPage();
  const steps = { load: [], navigation: [], action: [] };
  let step = steps.load;
  tab.on("request", (request) => step.push(request));
  // Prefetches start a little later than the page is ready.
  const settle = async () => {
    await tab.waitForLoadState("networkidle");
    await sleep(700);
  };

  await tab.goto(`${ORIGIN}/`);
  await settle();
  // A real navigation keeps this.
  await tab.evaluate(() => (window.sameDocument = true));

  step = steps.navigation;
  await tab.click("#nav-listing");
  await tab.waitForURL(`${ORIGIN}${LISTING}`);
  await tab.waitForSelector("[data-testid=listing-page]");
  await settle();
  if (!(await tab.evaluate(() => window.sameDocument)))
    throw new Error("The click loaded a new document");

  step = steps.action;
  await tab.locator(".add-to-cart:not([disabled])").first().click();
  await tab.waitForFunction(
    () => document.querySelector("[data-testid=cart-count]").textContent === "1",
  );
  await settle();

  const navigation = exactlyOne(
    steps.navigation.filter((r) => isRsc(r) && !isPrefetch(r) && page(r) === LISTING),
    "the navigation",
  );
  const action = exactlyOne(
    steps.action.filter((r) => r.method() === "POST"),
    "the action",
  );
  const captured = [await record("rsc-nav", navigation), await record("server-action", action)];
  // On Vercel, the CDN serves the chunks.
  if (target !== "next-vercel-fn") captured.push(await captureChunk(browser));

  const prefetches = {};
  for (const [name, requests] of Object.entries(steps)) {
    prefetches[name] = await Promise.all(
      requests.filter(isPrefetch).map((r) => record("prefetch", r)),
    );
  }
  await context.close();
  return { captured, prefetches };
}

async function captureChunk(browser) {
  const context = await browser.newContext();
  const tab = await context.newPage();
  const chunks = new Map();
  tab.on("response", (response) => {
    const request = response.request();
    if (request.resourceType() !== "script" || chunks.has(request.url())) return;
    chunks.set(
      request.url(),
      response.body().then(({ length }) => ({ request, bytes: length })),
    );
  });
  for (const url of CHUNK_PAGES) await tab.goto(ORIGIN + url, { waitUntil: "networkidle" });
  const loaded = await Promise.all(chunks.values());
  loaded.sort((a, b) => Math.abs(a.bytes - CHUNK_BYTES) - Math.abs(b.bytes - CHUNK_BYTES));
  const [{ request, bytes }] = loaded;
  const result = { ...(await record("static-js", request)), bytes };
  await context.close();
  return result;
}

fs.mkdirSync(DIRECTORY, { recursive: true });
const prefetchFile = path.join(DIRECTORY, "prefetches.json");
const prefetches = fs.existsSync(prefetchFile)
  ? JSON.parse(fs.readFileSync(prefetchFile, "utf8"))
  : {};
const backend = await startBackends();
const browser = await launchBrowser();
try {
  for (const target of targets) {
    const server = await startForBrowser(target, { port: PORT });
    try {
      const result = await capture(browser, target);
      prefetches[target] = result.prefetches;
      fs.writeFileSync(
        path.join(DIRECTORY, `${target}.json`),
        `${JSON.stringify(result.captured, null, 2)}\n`,
      );
      const counts = Object.entries(result.prefetches).map(
        ([name, list]) => `${name} ${list.length}`,
      );
      console.log(
        `${target}: ${result.captured.map((r) => r.scenario).join(", ")}; prefetches: ${counts.join(", ")}`,
      );
    } finally {
      await server.stop();
    }
  }
  fs.writeFileSync(prefetchFile, `${JSON.stringify(prefetches, null, 2)}\n`);
} finally {
  await browser.close();
  await backend.stop();
}
