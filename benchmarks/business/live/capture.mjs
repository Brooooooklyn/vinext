#!/usr/bin/env node
// Records the client navigation and the Server Action of the hosted builds with a real browser.
//   node live/capture.mjs next|vinextEast --yes
// It counts each request of the browser before it leaves (live/budget.mjs), and stops after 150.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { reserve } from "./budget.mjs";
import * as hosts from "./hosts.mjs";
const LIVE = import.meta.dirname;
const target = process.argv[2];
if (!["next", "vinextEast"].includes(target)) throw new Error("capture.mjs next|vinextEast");
const origin = hosts.origin(target);
const MAX = 150;
/** The most calls to the test API that one page of this app makes. Which page it is, is not known here. */
const CALLS = 5;
const host = target === "next" ? "vercel" : "cloudflare";
const plan = { vercel: 0, cloudflare: 0 };
plan[host] += MAX;
plan.cloudflare += MAX * CALLS;
if (!process.argv.includes("--yes")) {
  console.log(
    `At most ${plan.vercel} requests to Vercel and ${plan.cloudflare} to Cloudflare. Add --yes`,
  );
  process.exit();
}
const purse = reserve(plan);
const { chromium } = createRequire("/")("playwright");
const LISTING = "/category/shoes?page=2&sort=price";
const proxy = process.env.BENCH_LOCAL ? undefined : { server: process.env.HTTPS_PROXY };
const browser = await chromium.launch({ proxy });
const tab = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
let count = 0;
await tab.route("**/*", (route) => {
  const url = new URL(route.request().url());
  try {
    if (url.origin !== origin) throw new Error("Not our app");
    purse.spend(host);
    if (!/\.\w+$/.test(url.pathname)) purse.spend("cloudflare", CALLS); // not a file
  } catch {
    return route.abort();
  }
  const id = { "user-agent": "bizbench/1.0", "x-bench-id": `capture-${target}-${count++}` };
  return route.continue({ headers: { ...route.request().headers(), ...id } });
});
const all = [];
const errors = [];
tab.on("request", (r) => all.push(r));
tab.on("pageerror", (e) => errors.push(String(e)));
await tab.goto(`${origin}/`);
await tab.waitForLoadState("networkidle");
await tab.waitForTimeout(700);
let mark = all.length;
await tab.click("#nav-listing");
await tab.waitForURL(`${origin}${LISTING}`);
await tab.waitForSelector("[data-testid=listing-page]");
await tab.waitForLoadState("networkidle");
const nav = all
  .slice(mark)
  .filter(
    (r) =>
      "rsc" in r.headers() &&
      !("next-router-prefetch" in r.headers()) &&
      new URL(r.url()).pathname === "/category/shoes",
  );
mark = all.length;
await tab.locator(".add-to-cart:not([disabled])").first().click();
await tab.waitForFunction(
  () => document.querySelector("[data-testid=cart-count]").textContent === "1",
);
await tab.waitForTimeout(500);
const post = all.slice(mark).filter((r) => r.method() === "POST");
const record = async (scenario, r) => {
  const headers = {};
  for (const [k, v] of Object.entries(await r.allHeaders()))
    if (
      !k.startsWith(":") &&
      !/^(host|connection|content-length|cookie|user-agent|x-bench-id|accept-encoding)$/.test(k)
    )
      headers[k] = v;
  const u = new URL(r.url());
  return {
    scenario,
    method: r.method(),
    path: u.pathname + u.search,
    headers,
    body: r.postDataBuffer()?.toString("base64"),
  };
};
console.log(target, { requests: all.length, nav: nav.length, post: post.length, errors });
if (nav.length !== 1 || post.length !== 1) process.exitCode = 1;
else
  fs.writeFileSync(
    path.join(LIVE, `captured-${target === "next" ? "next" : "vinext"}.json`),
    JSON.stringify(
      [await record("rsc-nav", nav[0]), await record("server-action", post[0])],
      null,
      1,
    ),
  );
await browser.close();
purse.close();
