#!/usr/bin/env node
// Two builds of vinext on two Workers in the same region: sends each request to both, one after the
// other, in alternating order. Then: node live/collect.mjs <each results file>, node live/ab-report.mjs.
//
//   node live/ab.mjs [--n=36] [--warm=6] [--scenarios=a,b] [--targets=vinextEast,vinext]
//
// It writes results/ab-<target>-<time>.json.
//
// The CPU and wall times come from Cloudflare's log of each invocation, not from here. It counts its
// requests in live/spent.json like measure.mjs, with the same limit, and stops after three errors in a row.
import fs from "node:fs";
import path from "node:path";

const LIVE = import.meta.dirname;
// 1,000 more than live/measure.mjs allows: agreed for the last run.
const MAX_TOTAL = 10_740;
const PAUSE_MS = 40;
const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const N = Number(arg("n", 36));
const WARM = Number(arg("warm", 6));
const state = JSON.parse(fs.readFileSync(path.join(LIVE, "state.json"), "utf8"));
const TARGETS = arg("targets", "vinextEast,vinext").split(",");
const origin = (target) => `https://${state.names[target]}.${state.workersSubdomain}.workers.dev`;

// `calls`: requests to the mock API that one request causes. They run on Cloudflare too.
const SCENARIOS = {
  landing: { path: () => "/", calls: 0 },
  "isr-product": { path: () => "/isr/products/42", calls: 0 },
  "product-ssr": { path: (i) => `/products/${100 + i}`, calls: 3 },
  "product-cached": { path: (i) => `/cached/products/${10 + (i % 5)}`, calls: 1 },
  listing: { path: () => "/category/shoes?page=2&sort=price", calls: 1 },
  "admin-table": { path: () => "/admin/orders?rows=500", calls: 0 },
  "api-json": { path: () => "/api/products?limit=50&q=shoe", calls: 0 },
  "pages-api": { path: () => "/api/legacy/products?limit=50&q=shoe", calls: 0 },
  // Another server's stream, passed on: 50 or 10 events, 20 ms apart. Only when named.
  "relay-50": { path: () => "/api/relay?n=50&gap=20", calls: 1, extra: true },
  "relay-10": { path: () => "/api/relay?n=10&gap=20", calls: 1, extra: true },
};
const only =
  arg("scenarios")?.split(",") ?? Object.keys(SCENARIOS).filter((id) => !SCENARIOS[id].extra);
const spentFile = path.join(LIVE, "spent.json");
const spent = JSON.parse(fs.readFileSync(spentFile, "utf8"));
const planned = only.reduce(
  (a, id) => a + TARGETS.length * (N + WARM) * (1 + SCENARIOS[id].calls),
  0,
);
console.log(`${planned} requests planned, ${MAX_TOTAL - spent.cloudflare} left`);
if (spent.cloudflare + planned > MAX_TOTAL) throw new Error("That is over the limit");

let errors = 0;
async function send(target, url, id, calls) {
  spent.cloudflare += 1 + calls;
  const start = performance.now();
  const res = await fetch(origin(target) + url, {
    headers: { "user-agent": "bizbench/1.0", "x-bench-id": id },
  });
  const headersMs = performance.now() - start;
  const data = await res.arrayBuffer();
  errors = res.status >= 400 ? errors + 1 : 0;
  if (errors >= 3) throw new Error(`Three errors in a row, last ${res.status} at ${url}`);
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
    const { path: url, calls } = SCENARIOS[id];
    for (let i = 0; i < WARM; i++)
      for (const target of TARGETS) await send(target, url(800 - i), `${id}-w${i}`, calls);
    const from = Date.now();
    const got = Object.fromEntries(TARGETS.map((t) => [t, { seen: {}, client: [], bytes: 0 }]));
    for (let i = 0; i < N; i++) {
      for (const target of i % 2 ? [...TARGETS].reverse() : TARGETS) {
        const r = await send(target, url(i), `${id}-${i}`, calls);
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
  fs.writeFileSync(spentFile, JSON.stringify(spent));
  for (const target of TARGETS) {
    const file = path.join(LIVE, `results/ab-${target}-${startedAt.replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(file, JSON.stringify(runs[target]));
    console.log(file);
  }
  console.log("requests so far:", JSON.stringify(spent));
}
