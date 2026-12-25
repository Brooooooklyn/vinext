#!/usr/bin/env node
// Two builds of vinext on two Workers in the same region: sends each request to both, one after the
// other, in alternating order. Then: node live/collect.mjs <each results file>, node live/ab-report.mjs.
//
//   node live/ab.mjs [--n=36] [--warm=6] [--scenarios=a,b] [--targets=vinextEast,vinext]
//                    [--out=live/results] [--yes]
//
// It writes ab-<target>-<time>.json into the results folder. Without --yes it only prints the plan.
//
// The CPU and wall times come from Cloudflare's log of each invocation, not from here. live/budget.mjs
// limits the requests of all runs together. It stops after three errors in a row.
import fs from "node:fs";
import path from "node:path";
import { reserve } from "./budget.mjs";
import { origin } from "./hosts.mjs";
import { agreed, apiCalls, arg, RESULTS } from "./measure.mjs";

const PAUSE_MS = 40;
const N = Number(arg("n", 36));
const WARM = Number(arg("warm", 6));
const TARGETS = arg("targets", "vinextEast,vinext").split(",");
if (!TARGETS.every((t) => ["vinextEast", "vinext"].includes(t)))
  throw new Error("--targets=vinextEast,vinext");

const SCENARIOS = {
  landing: { path: () => "/" },
  "isr-product": { path: () => "/isr/products/42" },
  "product-ssr": { path: (i) => `/products/${100 + i}` },
  "product-cached": { path: (i) => `/cached/products/${10 + (i % 5)}` },
  listing: { path: () => "/category/shoes?page=2&sort=price" },
  "admin-table": { path: () => "/admin/orders?rows=500" },
  "api-json": { path: () => "/api/products?limit=50&q=shoe" },
  "pages-api": { path: () => "/api/legacy/products?limit=50&q=shoe" },
  // Another server's stream, passed on: 50 or 10 events, 20 ms apart. Only when named.
  "relay-50": { path: () => "/api/relay?n=50&gap=20", extra: true },
  "relay-10": { path: () => "/api/relay?n=10&gap=20", extra: true },
};
const only =
  arg("scenarios")?.split(",") ?? Object.keys(SCENARIOS).filter((id) => !SCENARIOS[id].extra);
if (!only.every((id) => SCENARIOS[id])) throw new Error("--scenarios has an unknown name");
const lead = (id, i) => ({ url: SCENARIOS[id].path(800 - i), bench: `${id}-w${i}` });
const measured = (id, i) => ({ url: SCENARIOS[id].path(i), bench: `${id}-${i}` });
// Each request, and its calls to the mock API: they run on Cloudflare too.
const plan = { vercel: 0, cloudflare: 0 };
for (const id of only) {
  const calls = apiCalls("vinext");
  for (let i = 0; i < WARM; i++) plan.cloudflare += 1 + calls(id, lead(id, i).url);
  for (let i = 0; i < N; i++) plan.cloudflare += 1 + calls(id, measured(id, i).url);
}
plan.cloudflare *= TARGETS.length;
if (!agreed(plan)) process.exit();
const purse = reserve(plan);
const calls = Object.fromEntries(TARGETS.map((target) => [target, apiCalls(target)]));

const errors = {}; // for each Worker: the other one's good answers must not hide them
async function send(target, id, { url, bench }) {
  purse.spend("cloudflare", 1 + calls[target](id, url));
  const start = performance.now();
  const res = await fetch(origin(target) + url, {
    redirect: "manual",
    headers: { "user-agent": "bizbench/1.0", "x-bench-id": bench },
  });
  const headersMs = performance.now() - start;
  const data = await res.arrayBuffer();
  errors[target] = res.status >= 400 ? (errors[target] ?? 0) + 1 : 0;
  if (errors[target] >= 3) throw new Error(`Three errors in a row, last ${res.status} at ${url}`);
  return {
    client: [
      +headersMs.toFixed(1),
      +(performance.now() - start).toFixed(1),
      res.headers.get("cf-placement") ?? res.headers.get("cf-ray"),
    ],
    status: `${res.status} ${res.headers.get("x-vinext-cache") ?? ""}`,
    bytes: data.byteLength,
    length: res.headers.get("content-length") !== null,
  };
}

const startedAt = new Date().toISOString();
const runs = Object.fromEntries(
  TARGETS.map((target) => [target, { target, startedAt, n: N, warm: WARM, scenarios: {} }]),
);
try {
  for (const id of only) {
    for (let i = 0; i < WARM; i++)
      for (const target of TARGETS) await send(target, id, lead(id, i));
    const from = Date.now();
    const got = Object.fromEntries(TARGETS.map((t) => [t, { seen: {}, client: [], bytes: 0 }]));
    for (let i = 0; i < N; i++) {
      for (const target of i % 2 ? [...TARGETS].reverse() : TARGETS) {
        const r = await send(target, id, measured(id, i));
        const g = got[target];
        g.seen[r.status] = (g.seen[r.status] ?? 0) + 1;
        g.client.push(r.client);
        g.bytes = r.bytes;
        g.length = r.length;
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    }
    for (const target of TARGETS) {
      runs[target].scenarios[id] = { from, to: Date.now(), n: N, ...got[target] };
      const { seen, bytes, length, client } = got[target];
      const ttfb = client.map((c) => c[0]).sort((a, b) => a - b)[client.length >> 1];
      console.log(id.padEnd(15), target.padEnd(11), JSON.stringify(seen), bytes, length, ttfb);
    }
  }
} finally {
  purse.close();
  fs.mkdirSync(RESULTS, { recursive: true });
  for (const target of TARGETS) {
    const file = path.join(RESULTS, `ab-${target}-${startedAt.replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(file, JSON.stringify(runs[target]));
    console.log(file);
  }
}
