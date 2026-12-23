// Scenario definitions shared by bench.mjs. `conc` is the closed-loop concurrency used to find capacity;
// it is higher where upstream waiting, not CPU, would otherwise cap throughput.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPTURED_DIR } from "./targets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const payload = (f) => join(here, "payloads", f);
const get = (id, group, label, path, extra = {}) => ({
  id,
  group,
  label,
  method: "GET",
  path,
  conc: 64,
  ...extra,
});
const post = (id, group, label, path, body, contentType, extra = {}) => ({
  id,
  group,
  label,
  method: "POST",
  path,
  body: payload(body),
  contentType,
  conc: 64,
  ...extra,
});

export const STATIC_ON_CDN = ["landing", "isr-product", "isr-churn", "static-js"];

export const SCENARIOS = [
  get("landing", "Storefront", "Marketing landing page (static)", "/"),
  get("isr-product", "Storefront", "ISR product page, cache hit", "/isr/products/42"),
  get(
    "isr-churn",
    "Storefront",
    "ISR, 100 pages, revalidate 1 s",
    "/isr-hot/products/([1-9][0-9]?|100)",
    { regex: true },
  ),
  get(
    "product-ssr",
    "Storefront",
    "Product page, SSR, 3 upstream calls",
    "/products/[1-9][0-9]{0,2}",
    { regex: true },
  ),
  get(
    "product-cached",
    "Storefront",
    "Product page, SSR, cached data",
    "/cached/products/[1-4][0-9]",
    { regex: true },
  ),
  get("listing", "Storefront", "Category listing, 48 cards", "/category/shoes?page=2&sort=price"),
  get("rsc-nav", "Storefront", "Client navigation (RSC payload)", null, { captured: "rsc-nav" }),
  {
    id: "server-action",
    group: "Storefront",
    label: "Add to cart (Server Action)",
    method: "POST",
    captured: "server-action",
    conc: 64,
  },
  // More than 16 at once can exceed the 128 MB of a Worker, and then all of them fail.
  get("admin-table", "Back office", "Admin table, 500 rows", "/admin/orders?rows=500", { conc: 8 }),
  get("dashboard", "Back office", "Dashboard, 4 streamed widgets", "/dashboard", { conc: 256 }),
  get("orders-db", "Back office", "Orders page, Postgres", "/orders", { conc: 64 }),
  get("account", "Accounts", "Account page, JWT in proxy.ts", "/account", { auth: true }),
  get("account-redirect", "Accounts", "Signed-out redirect in proxy.ts", "/account"),
  post(
    "api-login",
    "Accounts",
    "Login, bcrypt + JWT",
    "/api/login",
    "login.json",
    "application/json",
    { conc: 8 },
  ),
  get("blog", "Content", "Blog post, Markdown + highlighting", "/blog/hello-world"),
  get("og-image", "Content", "Open Graph image", "/api/og?title=Hello", { conc: 8 }),
  get("api-json", "APIs", "JSON search API", "/api/products?limit=50&q=shoe"),
  post(
    "api-order",
    "APIs",
    "Create order, zod validation",
    "/api/orders",
    "order.json",
    "application/json",
  ),
  post(
    "api-webhook",
    "APIs",
    "Payment webhook, HMAC",
    "/api/webhooks/payment",
    "webhook.json",
    "application/json",
    { webhook: true },
  ),
  get("api-bff", "APIs", "BFF, 5 upstream calls", "/api/bff/home", { conc: 128 }),
  get("api-chat", "APIs", "AI-chat style SSE, 50 chunks / 1 s", "/api/chat?tokens=50", {
    conc: 400,
  }),
  get("api-csv", "APIs", "CSV export, 20,000 rows", "/api/export?rows=20000", { conc: 16 }),
  post("api-upload", "APIs", "1 MB multipart upload + SHA-256", "/api/upload", "upload.bin", null, {
    conc: 16,
    multipart: true,
  }),
  get(
    "pages-ssr",
    "Pages Router",
    "Product page, getServerSideProps",
    "/legacy/products/[1-9][0-9]{0,2}",
    { regex: true },
  ),
  get("pages-api", "Pages Router", "JSON search API route", "/api/legacy/products?limit=50&q=shoe"),
  get("static-js", "Assets", "Static JS chunk", null, { captured: "static-js" }),
  { id: "mixed", group: "Mixed", label: "Mixed storefront traffic", mixed: true, conc: 64 },
];

export const MIX = [
  ["listing", 30],
  ["product-ssr", 25],
  ["rsc-nav", 15],
  ["landing", 10],
  ["api-json", 10],
  ["account", 5],
  ["blog", 3],
  ["admin-table", 2],
];

export function captured(target) {
  const f = join(CAPTURED_DIR, `${target}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [];
}

export function supported(scenario, target) {
  if (target !== "next-vercel-fn") return true;
  // Without its static pages, the mix would be another workload there.
  return !STATIC_ON_CDN.includes(scenario.id) && !scenario.mixed;
}
