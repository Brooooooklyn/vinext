#!/usr/bin/env node
// Sends paced requests, one at a time, to the hosted apps. The main numbers come from inside the
// servers; the times seen here only serve to estimate what the network adds. Next.js hands out its own
// records (probes/instrumentation.ts); the Workers' come from Cloudflare's logs and traces (collect.mjs),
// matched by the time window and the request's id.
//
//   node live/measure.mjs --target=next|vinext|vinextEast [--n=40] [--warm=10] [--scenarios=a,b]
//                         [--out=live/results] [--yes]
//
// Without --yes it only prints the plan and the price. live/budget.mjs limits the requests of all runs
// together. It stops after three errors in a row, and at once when Vercel takes a request for a bot's.
// live/run.mjs measures both hosts with the functions of this file.
import fs from "node:fs";
import path from "node:path";
import { sessionCookie, uploadContentType, webhookHeaders } from "../harness/requests.mjs";
import { left, price, reserve } from "./budget.mjs";
import { origin } from "./hosts.mjs";

const LIVE = import.meta.dirname;
const PAUSE_MS = 40;
const body = (name) => fs.readFileSync(path.join(LIVE, "../harness/payloads", name));
const json = { "content-type": "application/json" };

// group: which Vercel function runs it, so that the right probe is asked for the records.
// captured: recorded from a build (live/capture.mjs), so another build may not know it.
export const SCENARIOS = {
  landing: { path: "/", group: "app" },
  "isr-product": { path: "/isr/products/42", group: "app" },
  "product-ssr": { path: (i) => `/products/${100 + i}`, group: "app" },
  "product-cached": { path: (i) => `/cached/products/${10 + (i % 5)}`, group: "app" },
  listing: { path: "/category/shoes?page=2&sort=price", group: "app" },
  "rsc-nav": { group: "app", captured: true },
  "server-action": { group: "app", captured: true },
  "admin-table": { path: "/admin/orders?rows=500", group: "app" },
  dashboard: { path: "/dashboard", group: "app" },
  account: { path: "/account", group: "app", headers: { cookie: await sessionCookie() } },
  blog: { path: "/blog/hello-world", group: "app" },
  "api-login": {
    path: "/api/login",
    method: "POST",
    body: body("login.json"),
    headers: json,
    group: "route",
  },
  "og-image": { path: "/api/og?title=Hello", group: "route" },
  "api-json": { path: "/api/products?limit=50&q=shoe", group: "route" },
  "api-order": {
    path: "/api/orders",
    method: "POST",
    body: body("order.json"),
    headers: json,
    group: "route",
  },
  "api-webhook": {
    path: "/api/webhooks/payment",
    method: "POST",
    body: body("webhook.json"),
    headers: { ...json, ...webhookHeaders() },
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
const PROBE = {
  app: "/probe",
  route: "/api/probe",
  pages: "/legacy/probe",
  pagesApi: "/api/legacy/probe",
};

// Calls to the mock API that one request causes. The API runs on Cloudflare, so they count there.
export const UPSTREAM = {
  "product-ssr": 3,
  listing: 1,
  "rsc-nav": 1,
  "server-action": 1,
  dashboard: 4,
  account: 1,
  blog: 1,
  "api-bff": 5,
  "pages-ssr": 3,
  "relay-50": 1,
  "relay-10": 1,
};
// After an action, vinext asks for the same listing twice (ACTION_RERENDER in harness/parity.mjs).
const UPSTREAM_VINEXT = { "server-action": 2 };
/** These pages call the API three times to fill a cache, and not again while the cache is fresh. */
const CACHED = new Set(["isr-product", "product-cached"]);
/**
 * Makes a counter for the API calls of one run on one host. Requests can arrive before the cache is
 * filled, so for a cached page the first three requests of each address count, which is on the high side.
 */
export function apiCalls(target) {
  const asked = new Map();
  return (id, address) => {
    if (!CACHED.has(id)) return (target === "next" ? 0 : UPSTREAM_VINEXT[id]) || UPSTREAM[id] || 0;
    asked.set(address, (asked.get(address) ?? 0) + 1);
    return asked.get(address) > 3 ? 0 : 3;
  };
}

export const hostOf = (target) => (target === "next" ? "vercel" : "cloudflare");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The recorded request of a scenario, or undefined if there is none. */
function captured(target, id) {
  const file = path.join(LIVE, `captured-${target === "next" ? "next" : "vinext"}.json`);
  if (!fs.existsSync(file)) return undefined;
  const r = JSON.parse(fs.readFileSync(file, "utf8")).find((c) => c.scenario === id);
  if (!r) return undefined;
  // `origin` and `referer` name the host.
  const headers = Object.entries(r.headers).map(([name, value]) => [
    name,
    value.replace(/^https?:\/\/[^/]+/, origin(target)),
  ]);
  return {
    method: r.method,
    path: r.path,
    headers: Object.fromEntries(headers),
    body: r.body && Buffer.from(r.body, "base64"),
  };
}

/**
 * All requests of one scenario on one host, and what they count for: `warm` lead-in requests, a probe,
 * `n` measured requests, a probe. Only Next.js has probes. Undefined if nothing was recorded for it.
 */
export function block(target, id, { n, warm }) {
  const r = { ...SCENARIOS[id] };
  if (r.captured) {
    const recorded = captured(target, id);
    if (!recorded) return undefined;
    Object.assign(r, recorded);
  }
  const calls = apiCalls(target);
  const at = (i, bench) => {
    const address = typeof r.path === "function" ? r.path(i) : r.path;
    return { ...r, path: address, bench, calls: calls(id, address) };
  };
  const probe = (k) =>
    target === "next" ? [{ path: PROBE[r.group], bench: `probe-${id}-${k}`, calls: 0 }] : [];
  const lead = Array.from({ length: warm }, (_, i) => at(800 - i, `${id}-w${i}`));
  const parts = {
    lead,
    before: probe(1),
    measured: Array.from({ length: Math.min(r.n ?? n, n) }, (_, i) => at(i, `${id}-${i}`)),
    after: probe(2),
  };
  const plan = { vercel: 0, cloudflare: 0 };
  for (const request of Object.values(parts).flat()) {
    plan[hostOf(target)]++;
    plan.cloudflare += request.calls;
  }
  return { target, id, ...parts, plan };
}
export const sum = (plans) => ({
  vercel: plans.reduce((a, p) => a + p.vercel, 0),
  cloudflare: plans.reduce((a, p) => a + p.cloudflare, 0),
});
/** Prints what a plan sends and costs. Returns whether --yes was given. */
export function agreed(plan) {
  const rest = left();
  console.log(
    `Plan: ${plan.cloudflare} requests to Cloudflare (${rest.cloudflare} left) and ${plan.vercel} to ` +
      `Vercel (${rest.vercel} left), at most $${price(plan).toFixed(2)}`,
  );
  const yes = process.argv.includes("--yes");
  if (!yes) console.log("Nothing was sent. Add --yes to send them.");
  return yes;
}

const errors = {};
/** Sends one request, counted before it leaves. Undefined if there was no answer at all. */
export async function send(purse, target, r) {
  purse.spend(hostOf(target));
  if (r.calls) purse.spend("cloudflare", r.calls);
  const failed = (what) => {
    errors[target] = (errors[target] ?? 0) + 1;
    if (errors[target] >= 3)
      throw new Error(`Three errors in a row, last ${what} at ${r.path}: stopping`);
  };
  const start = performance.now();
  let res, data, headersMs;
  try {
    res = await fetch(origin(target) + r.path, {
      method: r.method ?? "GET",
      body: r.body,
      redirect: "manual",
      headers: { "user-agent": "bizbench/1.0", "x-bench-id": r.bench, ...r.headers },
      signal: AbortSignal.timeout(60_000),
    });
    headersMs = performance.now() - start;
    data = Buffer.from(await res.arrayBuffer());
  } catch (error) {
    failed(error.cause?.code ?? error.name);
    return undefined;
  }
  const totalMs = performance.now() - start;
  if (res.headers.get("x-vercel-mitigated"))
    throw new Error(`Challenged by the host at ${r.path}: stopping`);
  if (res.status >= 400) failed(res.status);
  else errors[target] = 0;
  return {
    headersMs,
    totalMs,
    status: res.status,
    type: res.headers.get("content-type") ?? "",
    bytes: data.length,
    cache: res.headers.get("x-vercel-cache") ?? res.headers.get("x-vinext-cache"),
    data,
    region:
      res.headers.get("cf-placement") ??
      res.headers.get("x-vercel-id") ??
      res.headers.get("cf-ray"),
  };
}
async function readProbe(purse, target, [request]) {
  if (!request) return null;
  const text = (await send(purse, target, request))?.data.toString() ?? "null";
  const encoded = /id="probe">([^<]+)</.exec(text)?.[1];
  try {
    return JSON.parse(encoded ? Buffer.from(encoded, "base64").toString() : text);
  } catch {
    return null; // an error page: the run goes on without these records
  }
}

/** Sends a block. Returns { skipped: why } if a recorded request no longer fits the build. */
export async function measure(purse, { target, id, lead, before, measured, after }) {
  // Both recorded requests are answered with React's own format, never with a page.
  let unknown = SCENARIOS[id].captured;
  const fits = (got) => got?.status === 200 && got.type.startsWith("text/x-component");
  const refused = (got) => ({
    skipped: `the recorded request does not fit this build (${got ? `${got.status} ${got.type}` : "no answer"})`,
  });
  const leadFrom = Date.now();
  for (const request of lead) {
    const got = await send(purse, target, request);
    if (unknown && !fits(got)) return refused(got);
    unknown = false;
  }
  // Both probes also hand out the CPU time of the whole process: the difference holds work that no
  // request record has.
  const first = await readProbe(purse, target, before);
  const from = Date.now();
  const seen = {};
  const client = [];
  let bytes = 0;
  for (const request of measured) {
    const got = await send(purse, target, request);
    if (unknown && !fits(got)) return refused(got);
    unknown = false;
    const key = got ? `${got.status} ${got.cache ?? ""}` : "no answer";
    seen[key] = (seen[key] ?? 0) + 1;
    if (got) bytes = got.bytes;
    client.push(
      got ? [+got.headersMs.toFixed(1), +got.totalMs.toFixed(1), got.region] : [null, null, null],
    );
    await sleep(PAUSE_MS);
  }
  const to = Date.now();
  const last = await readProbe(purse, target, after);
  console.log(
    target.padEnd(10),
    id.padEnd(16),
    JSON.stringify(seen),
    `${bytes} B`,
    last ? `records ${last.records?.length}` : "",
  );
  return {
    leadFrom, // the lead-in requests start here, the measured ones at `from`
    from,
    to,
    n: measured.length,
    warm: lead.length,
    seen,
    bytes,
    client,
    probe: last,
    before: first && {
      instance: first.instance,
      cpuMs: first.cpuMs,
      ageMs: first.ageMs,
      records: first.records?.length,
    },
  };
}
/** Where a run is kept: <folder>/<target>-<time>.json */
export function saveRun(folder, run) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${run.target}-${run.startedAt.replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(run));
  return file;
}
export const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
export const RESULTS = path.resolve(arg("out", path.join(LIVE, "results")));
/** The scenarios of --scenarios=a,b, or all. */
export function chosen(all = Object.keys(SCENARIOS)) {
  const ids = arg("scenarios")?.split(",") ?? all;
  const wrong = ids.find((id) => !SCENARIOS[id]);
  if (wrong !== undefined) throw new Error(`No scenario "${wrong}"`);
  return ids;
}

if (import.meta.main) {
  const target = arg("target");
  if (!["next", "vinext", "vinextEast"].includes(target))
    throw new Error("--target=next|vinext|vinextEast");
  const n = Number(arg("n", 40));
  const warm = Number(arg("warm", 10));
  const blocks = chosen()
    .map((id) => block(target, id, { n, warm }))
    .filter(Boolean);
  const plan = sum(blocks.map((b) => b.plan));
  if (agreed(plan)) {
    const purse = reserve(plan);
    const run = {
      target,
      startedAt: new Date().toISOString(),
      n,
      warm,
      scenarios: {},
      skipped: {},
    };
    try {
      for (const b of blocks) {
        const { skipped, ...result } = await measure(purse, b);
        if (skipped) {
          run.skipped[b.id] = skipped;
          console.log(target.padEnd(10), b.id.padEnd(16), "left out:", skipped);
        } else run.scenarios[b.id] = result;
      }
    } finally {
      purse.close();
      console.log(saveRun(RESULTS, run));
    }
  }
}
