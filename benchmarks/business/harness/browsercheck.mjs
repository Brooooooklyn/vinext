#!/usr/bin/env node
// Opens every page of every target in Chromium, and checks what a benchmark of HTTP responses
// cannot see: that the pages hydrate without errors, look the same, and work.
//
//   node harness/browsercheck.mjs [--targets=next-node,...]
//
// The reference for the visible text is next-node, so that target has to be among the targets.
// Writes results/browser.json, and exits with 1 if a check failed.
import fs from "node:fs";
import path from "node:path";
import { launchBrowser, startBackends, startForBrowser } from "./browser.mjs";
import { sessionCookie } from "./requests.mjs";
import { TARGETS } from "./targets.mjs";

const PORT = 8600;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const REFERENCE = "next-node";
const RESULT = path.resolve(import.meta.dirname, "../results/browser.json");

const only = process.argv.find((arg) => arg.startsWith("--targets="))?.slice("--targets=".length);
const selected = only ? only.split(",") : TARGETS;
if (!selected.includes(REFERENCE)) throw new Error(`Include ${REFERENCE}: it is the reference`);
const targets = [REFERENCE, ...selected.filter((target) => target !== REFERENCE)];

const PAGES = {
  landing: "/",
  "isr-product": "/isr/products/42",
  "isr-churn": "/isr-hot/products/7",
  "product-ssr": "/products/42",
  "product-cached": "/cached/products/42",
  listing: "/category/shoes?page=2&sort=price",
  "admin-table": "/admin/orders?rows=500",
  dashboard: "/dashboard",
  "orders-db": "/orders",
  blog: "/blog/hello-world",
  account: "/account",
  login: "/login",
  "pages-ssr": "/legacy/products/42",
  "not-found": "/products/999999",
};
const STATUS = { "not-found": 404 };

const count = (tab) => tab.locator("[data-testid=cart-count]").textContent();
const waitForCount = (tab, expected) =>
  tab.waitForFunction(
    (n) => document.querySelector("[data-testid=cart-count]").textContent === n,
    expected,
  );

/** What a user does. Each gets a tab without cookies, and throws if something does not work. */
const FLOWS = {
  async "server action updates the cart badge"(tab) {
    await tab.goto(`${ORIGIN}/category/shoes?page=2&sort=price`, { waitUntil: "networkidle" });
    if ((await count(tab)) !== "0") throw new Error("The cart is not empty");
    const buttons = tab.locator(".add-to-cart:not([disabled])");
    await buttons.nth(0).click();
    await waitForCount(tab, "1");
    await buttons.nth(1).click();
    await waitForCount(tab, "2");
    await tab.reload({ waitUntil: "networkidle" });
    await waitForCount(tab, "2");
  },
  async "server action works on the product page"(tab) {
    await tab.goto(`${ORIGIN}/products/42`, { waitUntil: "networkidle" });
    await tab.locator(".buy-box .add-to-cart, [data-testid=buy-box] .add-to-cart").click();
    await waitForCount(tab, "1");
  },
  async "legacy page updates the cart badge"(tab) {
    await tab.goto(`${ORIGIN}/legacy/products/42`, { waitUntil: "networkidle" });
    await tab.locator("[data-testid=buy-box] .add-to-cart").click();
    await waitForCount(tab, "1");
  },
  async "link navigation keeps the document"(tab) {
    await tab.goto(`${ORIGIN}/`, { waitUntil: "networkidle" });
    await tab.evaluate(() => (window.sameDocument = true));
    await tab.click("#nav-listing");
    await tab.waitForURL("**/category/shoes?page=2&sort=price");
    await tab.locator("[data-testid=product-card] a").first().click();
    await tab.waitForURL("**/products/*");
    await tab.waitForSelector("[data-testid=product-page]");
    if (!(await tab.evaluate(() => window.sameDocument)))
      throw new Error("It loaded a new document");
  },
  async "dashboard refresh loads new widgets"(tab) {
    await tab.goto(`${ORIGIN}/dashboard`, { waitUntil: "networkidle" });
    const response = tab.waitForResponse(
      (r) => "rsc" in r.request().headers() && r.url().includes("/dashboard"),
    );
    await tab.click("[data-testid=refresh-dashboard]");
    await (await response).finished();
    await tab.waitForSelector("[data-testid=refresh-dashboard]:not([disabled])");
    await tab.waitForSelector("[data-testid=widget-alerts]");
  },
  async "login opens the account"(tab) {
    await tab.goto(`${ORIGIN}/account`, { waitUntil: "networkidle" });
    if (new URL(tab.url()).pathname !== "/login") throw new Error(`Redirected to ${tab.url()}`);
    await tab.fill("[name=email]", "demo@example.com");
    await tab.fill("[name=password]", "correct-horse-battery-staple");
    await tab.click("[data-testid=login-form] button[type=submit]");
    await tab.waitForSelector("[data-testid=account-page]", { timeout: 10_000 });
  },
};

/** Records everything that the browser reports as an error. */
function watch(tab) {
  const errors = [];
  tab.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning")
      errors.push(`console: ${message.text()}`);
  });
  tab.on("pageerror", (error) => errors.push(`exception: ${error.message}`));
  tab.on("requestfailed", (request) => {
    // A navigation cancels prefetches that still run.
    if (request.failure()?.errorText !== "net::ERR_ABORTED") {
      errors.push(`${request.failure()?.errorText}: ${request.url()}`);
    }
  });
  return errors;
}

/** Elements with React's properties, among those that must have them after hydration. */
const hydration = (tab) =>
  tab.evaluate(() => {
    const elements = [...document.querySelectorAll("button, nav a, form")];
    const hydrated = elements.filter((element) =>
      Object.keys(element).some((key) => key.startsWith("__reactProps$")),
    );
    return { elements: elements.length, hydrated: hydrated.length };
  });

async function checkPage(browser, id) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = (await sessionCookie()).split(/=(.*)/s);
  await context.addCookies([{ name, value, url: ORIGIN }]);
  const tab = await context.newPage();
  const errors = watch(tab);
  const response = await tab.goto(ORIGIN + PAGES[id], { waitUntil: "networkidle" });
  const expected = STATUS[id] ?? 200;
  const { elements, hydrated } = await hydration(tab);
  const text = (await tab.locator("body").innerText()).replace(/\s+/g, " ").trim();
  const title = await tab.title();
  await context.close();
  const problems = errors.filter((error) => !(expected === 404 && /status of 404/.test(error)));
  if (response.status() !== expected) problems.push(`status ${response.status()}`);
  if (elements === 0 || hydrated !== elements) problems.push(`hydrated ${hydrated} of ${elements}`);
  return { status: response.status(), title, text, elements, problems };
}

async function checkFlow(browser, name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8000);
  const problems = watch(tab);
  try {
    await FLOWS[name](tab);
  } catch (error) {
    problems.push(error.message.split("\n")[0]);
  }
  await context.close();
  return { problems };
}

function difference(actual, expected) {
  let index = 0;
  while (actual[index] === expected[index]) index++;
  const from = Math.max(0, index - 40);
  return `"${actual.slice(from, index + 80)}" instead of "${expected.slice(from, index + 80)}"`;
}

const results = {};
const backend = await startBackends({ database: true });
const browser = await launchBrowser();
try {
  for (const target of targets) {
    const server = await startForBrowser(target, { port: PORT });
    const pages = {};
    const flows = {};
    try {
      for (const id of Object.keys(PAGES)) {
        const page = await checkPage(browser, id);
        const reference = target === REFERENCE ? page : results[REFERENCE].pages[id];
        if (page.text !== reference.text)
          page.problems.push(`text: ${difference(page.text, reference.text)}`);
        if (page.title !== reference.title) {
          page.problems.push(`title: ${difference(page.title, reference.title)}`);
        }
        pages[id] = page;
      }
      for (const name of Object.keys(FLOWS)) flows[name] = await checkFlow(browser, name);
    } finally {
      await server.stop();
    }
    results[target] = { pages, flows };
    const checks = [...Object.entries(pages), ...Object.entries(flows)];
    const failed = checks.filter(([, { problems }]) => problems.length > 0);
    console.log(`${target}: ${checks.length - failed.length} of ${checks.length} checks passed`);
    for (const [name, { problems }] of failed) {
      for (const problem of problems) console.log(`  ${name}: ${problem.slice(0, 400)}`);
    }
    if (failed.length > 0) process.exitCode = 1;
  }
} finally {
  await browser.close();
  await backend.stop();
}
for (const { pages } of Object.values(results)) {
  for (const page of Object.values(pages)) {
    page.characters = page.text.length;
    delete page.text;
  }
}
fs.writeFileSync(RESULT, `${JSON.stringify(results, null, 2)}\n`);
