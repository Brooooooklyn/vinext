#!/usr/bin/env node
// Records the client navigation and the Server Action of the hosted builds with a real browser.
//   node live/capture.mjs next|vinextEast
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const { chromium } = createRequire("/")("playwright");
const LIVE = import.meta.dirname;
const target = process.argv[2];
const state = JSON.parse(fs.readFileSync(path.join(LIVE, "state.json"), "utf8"));
const origin =
  target === "next"
    ? `https://${state.names.next}.vercel.app`
    : `https://${state.names.vinextEast}.${state.workersSubdomain}.workers.dev`;
const LISTING = "/category/shoes?page=2&sort=price";
const browser = await chromium.launch({ proxy: { server: process.env.HTTPS_PROXY } });
const tab = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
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
      !/^(host|connection|content-length|cookie|user-agent|accept-encoding)$/.test(k)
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
