#!/usr/bin/env node
// Sends paced requests, one at a time, to the hosted apps. The main numbers come from inside the servers;
// the times seen here only serve to estimate what the network adds. Next.js hands out its own records (probes/instrumentation.ts); the Workers' come
// from Cloudflare's logs and traces (collect.mjs), matched by the time window and the path.
//
//   node live/measure.mjs --target=next|vinext|vinextEast [--n=40] [--warm=15] [--scenarios=a,b]
//
// Hard limits: MAX_TOTAL requests to each host over all runs (live/spent.json), and it stops at the first
// sign of trouble: a bot challenge, or three errors in a row.
import fs from "node:fs";
import path from "node:path";
import { sessionCookie, uploadContentType, webhookHeaders } from "../harness/requests.mjs";

const LIVE = import.meta.dirname;
const MAX_TOTAL = { vercel: 10_000, cloudflare: 10_740 };
const PAUSE_MS = 40;
const arg = (name, fallback) =>
  process.argv
    .find((a) => a.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=") ?? fallback;
const state = JSON.parse(fs.readFileSync(path.join(LIVE, "state.json"), "utf8"));
const target = arg("target");
const origin = {
  next: `https://${state.names.next}.vercel.app`,
  vinext: `https://${state.names.vinext}.${state.workersSubdomain}.workers.dev`,
  vinextEast: `https://${state.names.vinextEast}.${state.workersSubdomain}.workers.dev`,
}[target];
if (!origin) throw new Error("--target=next|vinext|vinextEast");
const host = target === "next" ? "vercel" : "cloudflare";
const N = Number(arg("n", 40));
const WARM = Number(arg("warm", 10));

const spentFile = path.join(LIVE, arg("spent", "spent.json"));
const spent = fs.existsSync(spentFile)
  ? JSON.parse(fs.readFileSync(spentFile, "utf8"))
  : { vercel: 60, cloudflare: 500 };
const body = (name) => fs.readFileSync(path.join(LIVE, "../harness/payloads", name));
const capturedFile = path.join(LIVE, `captured-${target === "next" ? "next" : "vinext"}.json`);
const captured = fs.existsSync(capturedFile)
  ? JSON.parse(fs.readFileSync(capturedFile, "utf8"))
  : [];
const cap = (id) => {
  const r = captured.find((c) => c.scenario === id);
  return (
    r && {
      method: r.method,
      path: r.path,
      headers: r.headers,
      body: r.body && Buffer.from(r.body, "base64"),
    }
  );
};

// group: which Vercel function runs it, so that the right probe is asked for the records.
const S = {
  landing: { path: "/", group: "app" },
  "isr-product": { path: "/isr/products/42", group: "app" },
  "product-ssr": { path: (i) => `/products/${100 + i}`, group: "app" },
  "product-cached": { path: (i) => `/cached/products/${10 + (i % 5)}`, group: "app" },
  listing: { path: "/category/shoes?page=2&sort=price", group: "app" },
  "rsc-nav": { ...cap("rsc-nav"), group: "app", captured: true },
  "server-action": { ...cap("server-action"), group: "app", captured: true },
  "admin-table": { path: "/admin/orders?rows=500", group: "app" },
  dashboard: { path: "/dashboard", group: "app" },
  account: { path: "/account", group: "app", headers: { cookie: await sessionCookie() } },
  blog: { path: "/blog/hello-world", group: "app" },
  "api-login": {
    path: "/api/login",
    method: "POST",
    body: body("login.json"),
    headers: { "content-type": "application/json" },
    group: "route",
  },
  "og-image": { path: "/api/og?title=Hello", group: "route" },
  "api-json": { path: "/api/products?limit=50&q=shoe", group: "route" },
  "api-order": {
    path: "/api/orders",
    method: "POST",
    body: body("order.json"),
    headers: { "content-type": "application/json" },
    group: "route",
  },
  "api-webhook": {
    path: "/api/webhooks/payment",
    method: "POST",
    body: body("webhook.json"),
    headers: { "content-type": "application/json", ...webhookHeaders() },
    group: "route",
  },
  "api-bff": { path: "/api/bff/home", group: "route" },
  "api-csv": { path: "/api/export?rows=20000", group: "route", n: 20 },
  "api-upload": {
    path: "/api/upload",
    method: "POST",
    body: body("upload.bin"),
    headers: { "content-type": uploadContentType() },
    group: "route",
    n: 20,
  },
  "pages-ssr": { path: (i) => `/legacy/products/${100 + i}`, group: "pages" },
  "pages-api": { path: "/api/legacy/products?limit=50&q=shoe", group: "pagesApi" },
  "relay-50": { path: "/api/relay?n=50&gap=20", group: "route" },
  "relay-10": { path: "/api/relay?n=10&gap=20", group: "route" },
};
// Calls to the mock API that one request causes. It runs on Cloudflare, so they count there.
const UPSTREAM = {
  "product-ssr": 3,
  "product-cached": 1,
  "isr-product": 1,
  listing: 1,
  "rsc-nav": 1,
  "server-action": 2,
  dashboard: 4,
  account: 1,
  blog: 1,
  "api-bff": 5,
  "pages-ssr": 3,
  "relay-50": 1,
  "relay-10": 1,
};
const PROBE = {
  app: "/probe",
  route: "/api/probe",
  pages: "/legacy/probe",
  pagesApi: "/api/legacy/probe",
};
const only = arg("scenarios")?.split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let errors = 0;

async function send(r, id) {
  if (++spent[host] > MAX_TOTAL[host])
    throw new Error(`The limit of ${MAX_TOTAL[host]} requests to ${host} is reached`);
  spent.cloudflare += UPSTREAM[id.replace(/-w?\d+$/, "")] ?? 0;
  if (spent.cloudflare > MAX_TOTAL.cloudflare)
    throw new Error(`The limit of ${MAX_TOTAL.cloudflare} requests to cloudflare is reached`);
  const start = performance.now();
  const res = await fetch(origin + r.path, {
    method: r.method ?? "GET",
    body: r.body,
    redirect: "manual",
    headers: { "user-agent": "bizbench/1.0", "x-bench-id": id, ...r.headers },
  });
  const headersMs = performance.now() - start;
  const data = Buffer.from(await res.arrayBuffer());
  const totalMs = performance.now() - start;
  if (res.headers.get("x-vercel-mitigated"))
    throw new Error(`Challenged by the host at ${r.path}: stopping`);
  errors = res.status >= 400 ? errors + 1 : 0;
  if (errors >= 3)
    throw new Error(`Three errors in a row, last ${res.status} at ${r.path}: stopping`);
  return {
    headersMs,
    totalMs,
    status: res.status,
    bytes: data.length,
    cache: res.headers.get("x-vercel-cache") ?? res.headers.get("x-vinext-cache"),
    data,
    region:
      res.headers.get("cf-placement") ??
      res.headers.get("x-vercel-id") ??
      res.headers.get("cf-ray"),
  };
}
async function probe(group) {
  const { data } = await send({ path: PROBE[group] }, "probe");
  const text = data.toString();
  const encoded = /id="probe">([^<]+)</.exec(text)?.[1];
  return JSON.parse(encoded ? Buffer.from(encoded, "base64").toString() : text);
}

const run = { target, startedAt: new Date().toISOString(), n: N, warm: WARM, scenarios: {} };
const file = path.join(LIVE, "results", `${target}-${run.startedAt.replace(/[:.]/g, "-")}.json`);
fs.mkdirSync(path.dirname(file), { recursive: true });
try {
  for (const [id, r] of Object.entries(S)) {
    if ((only && !only.includes(id)) || (r.captured && !r.method)) continue;
    const at = (i) => ({ ...r, path: typeof r.path === "function" ? r.path(i) : r.path });
    const n = Math.min(r.n ?? N, N);
    for (let i = 0; i < WARM; i++) await send(at(900 - 100 - i), `${id}-w${i}`);
    // Both probes also hand out the CPU time of the whole process: the difference holds work that no request record has.
    const before = target === "next" ? await probe(r.group) : null;
    const from = Date.now();
    const seen = {};
    const client = [];
    let bytes = 0;
    for (let i = 0; i < n; i++) {
      const got = await send(at(i), `${id}-${i}`);
      const key = `${got.status} ${got.cache ?? ""}`;
      seen[key] = (seen[key] ?? 0) + 1;
      bytes = got.bytes;
      client.push([+got.headersMs.toFixed(1), +got.totalMs.toFixed(1), got.region]);
      await sleep(PAUSE_MS);
    }
    const to = Date.now();
    const p = target === "next" ? await probe(r.group) : null;
    run.scenarios[id] = {
      from,
      to,
      n,
      seen,
      bytes,
      client,
      probe: p,
      before: before && {
        instance: before.instance,
        cpuMs: before.cpuMs,
        ageMs: before.ageMs,
        records: before.records?.length,
      },
    };
    console.log(
      id.padEnd(16),
      JSON.stringify(seen),
      `${bytes} B`,
      p ? `records ${p.records?.length}` : "",
    );
  }
} finally {
  fs.writeFileSync(spentFile, JSON.stringify(spent));
  fs.writeFileSync(file, JSON.stringify(run));
  console.log("requests so far:", JSON.stringify(spent), file);
}
