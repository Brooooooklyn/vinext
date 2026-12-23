#!/usr/bin/env node
/** What a first visit downloads per page: requests, JS, CSS and HTML, all gzip -6 by this script so server settings do not matter.
 * `html` is the page itself; `prefetched` is what it loads for pages the visitor may open next (Flight payloads or HTML).
 *   node harness/pageweight.mjs [--targets=vinext-workerd,next-node] [--out=results/pageweight.json] */
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startTarget } from "./targets.mjs";
import { sleep } from "./lib.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const { sessionCookie } = await import("./requests.mjs");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const PORT = 8500;
const PAGES = {
  landing: "/",
  listing: "/category/shoes?page=2&sort=price",
  "product-ssr": "/products/42",
  dashboard: "/dashboard",
  "admin-table": "/admin/orders?rows=500",
  account: "/account",
  "pages-ssr": "/legacy/products/42",
};
const backend = spawn(process.execPath, [join(root, "backend", "server.mjs")], {
  stdio: "ignore",
  env: { ...process.env, PORT: "9100" },
});
await sleep(800);
const browser = await chromium.launch();
const rows = [];
try {
  for (const target of arg("targets", "vinext-workerd,next-node").split(",")) {
    const srv = await startTarget(target, { port: PORT, cpu: 1 });
    try {
      for (const [id, path] of Object.entries(PAGES)) {
        const ctx = await browser.newContext();
        const [name, ...v] = (await sessionCookie()).split("=");
        await ctx.addCookies([{ name, value: v.join("="), domain: "127.0.0.1", path: "/" }]);
        const page = await ctx.newPage();
        const w = {
          js: 0,
          css: 0,
          html: 0,
          prefetched: 0,
          jsRaw: 0,
          htmlRaw: 0,
          nJs: 0,
          requests: 0,
        };
        const errors = [],
          pending = [];
        page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 200)));
        page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
        page.on("response", (r) =>
          pending.push(
            (async () => {
              const b = await r.body().catch(() => Buffer.alloc(0)),
                gz = gzipSync(b, { level: 6 }).length,
                ct = r.headers()["content-type"] ?? "";
              w.requests++;
              if (/javascript/.test(ct)) {
                w.js += gz;
                w.jsRaw += b.length;
                w.nJs++;
              } else if (/css/.test(ct)) w.css += gz;
              else if (/x-component/.test(ct)) w.prefetched += gz;
              else if (/html/.test(ct) && r.request().resourceType() !== "document") {
                w.prefetched += gz;
              } else if (/html/.test(ct)) {
                w.html += gz;
                w.htmlRaw += b.length;
              }
            })(),
          ),
        );
        await page.goto(`http://127.0.0.1:${PORT}${path}`, { waitUntil: "networkidle" });
        await Promise.all(pending);
        rows.push({ target, page: id, ...w, errors });
        await ctx.close();
      }
    } finally {
      await srv.stop();
    }
  }
} finally {
  await browser.close();
  backend.kill();
}
writeFileSync(
  arg("out", join(root, "results", "pageweight.json")),
  JSON.stringify(rows, null, 2) + "\n",
);
console.table(rows.map((r) => ({ ...r, errors: r.errors.length })));
