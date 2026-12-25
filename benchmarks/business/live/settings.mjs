#!/usr/bin/env node
// Two Cloudflare settings that need no code, both with the same build:
//   A  as in the other hosted tests: a fixed region, which vinext does not set, and the Worker before
//      all files but /_next/static/, which is its default
//   B  no fixed region, and the Worker runs before a file only below /account, the one path that
//      targets/vinext/proxy.ts guards. Files of public/ are then sent without the Worker.
// A and B get each request in turn, one at a time. In round 2 the two Workers change places.
//
//   node live/settings.mjs --build=<folder> [--tag=one] [--n=30] [--warm=4] [--rounds=2] [--yes]
//   node live/collect.mjs live/results/settings-<tag>-1A.json   30 s later; also 1B, 2A, 2B
//   node live/settings.mjs report [--tag=one]
//
// Without --yes it only prints the plan. The mock API and the cache Workers must be online
// (live/hosts.mjs up). It also compares the answers of A and B: status, length and headers.
// At the end both apps have this build, with the settings of A.
import { createHash } from "node:crypto";
import diagnostics from "node:diagnostics_channel";
import fs from "node:fs";
import path from "node:path";
import { price, reserve } from "./budget.mjs";
import { deployApp, origin } from "./hosts.mjs";
import { apiCalls } from "./measure.mjs";

const LOCAL = Boolean(process.env.BENCH_LOCAL);
const PAUSE_MS = 40;
const MAX_PLAN = 1650;
const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const N = Number(arg("n", 30));
const WARM = Number(arg("warm", 4));
const ROUNDS = Number(arg("rounds", 2));
const TAG = arg("tag", "one");
if (!/^[a-z0-9]+$/.test(TAG)) throw new Error("--tag takes small letters and digits");
const base = path.join(import.meta.dirname, "results", `settings-${TAG}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const VARIANTS = {
  A: (config) => {
    config.placement = { region: "aws:us-east-1" };
    config.assets.run_worker_first = ["/*", "!/_next/static/*", "!/*/_next/static/*"];
  },
  B: (config) => {
    delete config.placement;
    config.assets.run_worker_first = ["/account", "/account/*"];
  },
};
const FILE = "/images/products/shoes.svg";
// How many requests to the mock API each one causes is in measure.mjs: they run on Cloudflare too.
const PAGES = {
  landing: { url: () => "/" },
  "isr-product": { url: () => "/isr/products/42" },
  "product-cached": { url: (i) => `/cached/products/${10 + (i % 4)}` }, // the lead-in fills all four
  "product-ssr": { url: (i) => `/products/${100 + i}` },
  "api-json": { url: () => "/api/products?limit=50&q=shoe" },
  account: { url: () => "/account", status: 307, location: "/login" }, // no cookie, so no call
  "public-file": { url: () => FILE },
};
// Asked for once from A and from B: paths where a static file, or the lack of one, could matter.
const CHECKS = [
  { url: "/vinext-client-entry-manifest.json" }, // written by the build, not meant for visitors
  { url: "/_next/static/none.js" },
  { url: "/images/products/none.svg" },
  { url: "/images/products/shoes%2Esvg" },
  { url: FILE, method: "HEAD" },
  { url: FILE, method: "POST" },
  { url: "/account/" },
  { url: "/account/orders" },
];
const SETTLE = 5;

/** The requests for a page in one round: the lead-in, then the measured ones. */
function requests(id) {
  const counter = apiCalls("vinext");
  const make = (i) => {
    const url = PAGES[id].url(i);
    return { status: 200, ...PAGES[id], url, calls: id === "account" ? 0 : counter(id, url) };
  };
  const lead = Array.from({ length: WARM }, (_, i) => make(id === "product-ssr" ? 700 - i : i));
  return { lead, measured: Array.from({ length: N }, (_, i) => make(i)) };
}
const pages = Object.keys(PAGES);
const perVariant = pages
  .flatMap((id) => Object.values(requests(id)).flat())
  .reduce((sum, request) => sum + 1 + request.calls, 0);
const plan = { cloudflare: ROUNDS * 2 * (perVariant + SETTLE) + 2 * CHECKS.length };

let purse;
const errors = {}; // for each Worker: the other one's good answers must not hide them
let opened = 0;
diagnostics.subscribe("undici:client:connected", () => opened++);

async function send(target, request, id) {
  purse.spend("cloudflare", 1 + (request.calls ?? 0));
  const got = await get(target, request, id).catch((error) => {
    if (error.stop) throw error;
    return { problem: error.cause?.code ?? error.message };
  });
  errors[target] = got.problem ? (errors[target] ?? 0) + 1 : 0;
  if (got.problem) console.log(`  ${id}: ${got.problem} at ${request.url}`);
  if (errors[target] >= 3) throw new Error("Three errors in a row: stopping");
  return got;
}
async function get(target, { url, method = "GET", status, location }, id) {
  const connections = opened;
  const start = performance.now();
  const res = await fetch(origin(target) + url, {
    method,
    redirect: "manual",
    headers: { "user-agent": "bizbench/1.0", "x-bench-id": `${TAG}-${id}` },
  });
  const first = performance.now() - start;
  const data = await res.arrayBuffer();
  const end = performance.now() - start;
  const { headers } = res;
  if (headers.get("x-vercel-mitigated") ?? headers.get("cf-mitigated"))
    throw Object.assign(new Error(`The host asks who we are at ${url}: stopping`), { stop: true });
  // The two Workers have different names: that is no difference between A and B.
  const { host } = new URL(origin(target));
  const nameless = (text) => text.replaceAll(host, "(host)");
  const body = nameless(Buffer.from(data).toString("latin1"));
  const to = headers.get("location");
  let problem;
  if (status ? res.status !== status : res.status === 429 || res.status >= 500)
    problem = `${res.status}`;
  else if (location && new URL(to ?? "/", origin(target)).pathname !== location)
    problem = `sent to ${nameless(to ?? "nowhere")}`;
  return {
    first: +first.toFixed(1),
    end: +end.toFixed(1),
    region: headers.get("cf-placement"),
    colo: headers.get("cf-ray")?.split("-")[1] ?? null,
    fresh: opened > connections,
    status: res.status,
    cache: headers.get("x-vinext-cache") ?? "",
    hash: createHash("sha1").update(body).digest("hex"),
    answer: describe(res, body, nameless),
    problem,
  };
}

// These differ from one request to the next, or are how the answer travels.
const VOLATILE = new Set(
  (
    "date age cf-ray cf-placement nel report-to reporting-endpoints server-timing alt-svc " +
    "connection keep-alive transfer-encoding"
  ).split(" "),
);
/** What a visitor sees of an answer. The etag holds the id of the cache Worker: it is taken out. */
function describe(res, body, nameless) {
  const out = { status: res.status, "body length": body.length };
  for (const [name, value] of res.headers)
    if (!VOLATILE.has(name))
      out[name] = nameless(value).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "(id)");
  return out;
}
const short = (value) => (value === undefined ? "none" : JSON.stringify(value).slice(0, 90));
/**
 * Adds the differences of a pair of answers to `found`: field => how often, and the first example.
 * `random`: A and B have also differed the other way round, so it is not the setting that does it.
 */
function compare(found, a, b) {
  if (!a.answer || !b.answer) return;
  const add = (field, x, y) => {
    const f = (found[field] ??= { times: 0, A: short(x), B: short(y), ways: [], random: false });
    f.times++;
    f.random ||= f.ways.includes(`${y}|${x}`);
    if (!f.ways.includes(`${x}|${y}`)) f.ways.push(`${x}|${y}`);
  };
  for (const field of new Set([...Object.keys(a.answer), ...Object.keys(b.answer)]))
    if (a.answer[field] !== b.answer[field]) add(field, a.answer[field], b.answer[field]);
  if (a.hash !== b.hash && a.answer["body length"] === b.answer["body length"])
    add("body, same length", a.hash.slice(0, 8), b.hash.slice(0, 8));
}

/** Waits until the new settings are the ones that answer: only A names a region in its answers. */
async function settle(target, variant, round) {
  if (LOCAL) return;
  for (let i = 0; i < SETTLE; i++) {
    await sleep(i ? 2500 : 5000);
    const { region } = await send(target, { url: "/" }, `${round}${variant}-settle-${i}`);
    if (region !== undefined && Boolean(region) === (variant === "A")) return;
  }
  throw new Error(`The settings of ${variant} did not arrive on ${target}`);
}

async function measure() {
  const build = arg("build");
  if (!build)
    throw new Error("--build=<folder> with bundle/, assets/ and wrangler.json is missing");
  const files = [];
  const summary = {
    tag: TAG,
    startedAt: new Date().toISOString(),
    n: N,
    warm: WARM,
    rounds: ROUNDS,
  };
  Object.assign(summary, { files, differences: {}, checks: [] });
  const runs = [];
  if (fs.existsSync(`${base}.json`)) throw new Error(`${base}.json exists: take another --tag`);
  purse = reserve(plan);
  try {
    for (let round = 1; round <= ROUNDS; round++) {
      const [A, B] = round % 2 ? ["vinext", "vinextEast"] : ["vinextEast", "vinext"];
      const targets = { A, B };
      await Promise.all(
        Object.entries(targets).map(([variant, target]) =>
          deployApp(path.resolve(build), target, VARIANTS[variant]),
        ),
      );
      const run = {};
      for (const [variant, target] of Object.entries(targets)) {
        await settle(target, variant, round);
        run[variant] = { target, variant, round, tag: TAG, n: N, scenarios: {} };
        const file = `${base}-${round}${variant}.json`;
        files.push(path.basename(file));
        runs.push([file, run[variant]]);
      }
      for (const id of pages) {
        const { lead, measured } = requests(id);
        const from = Date.now(); // the logs of the lead-in say which isolates it has warmed up
        for (const [i, request] of lead.entries())
          for (const variant of ["A", "B"])
            await send(targets[variant], request, `${round}${variant}-${id}-w${i}`);
        for (const variant of ["A", "B"])
          run[variant].scenarios[id] = {
            from,
            measuredFrom: Date.now(),
            to: Date.now(),
            n: 0,
            seen: {},
            client: [],
          };
        const found = (summary.differences[id] ??= {});
        for (let i = 0; i < N; i++) {
          const pair = {};
          for (const variant of i % 2 ? ["B", "A"] : ["A", "B"]) {
            const got = await send(targets[variant], measured[i], `${round}${variant}-${id}-${i}`);
            pair[variant] = got;
            const s = run[variant].scenarios[id];
            const { first, end, region, colo, fresh, problem } = got;
            s.client.push(problem ? null : { first, end, region, colo, fresh });
            const key = problem ? "error" : `${got.status} ${got.cache}`.trim();
            s.seen[key] = (s.seen[key] ?? 0) + 1;
            s.n++;
            s.to = Date.now();
            await sleep(PAUSE_MS);
          }
          compare(found, pair.A, pair.B);
        }
        const text = ["A", "B"].map((v) => {
          const s = run[v].scenarios[id];
          const first = median(s.client.filter(Boolean).map((c) => c.first));
          return `${v} ${JSON.stringify(s.seen)} ${first?.toFixed(0)} ms`;
        });
        console.log(`round ${round}  ${id.padEnd(15)} ${text.join("   ")}`);
      }
      if (round === 1)
        for (const [i, check] of CHECKS.entries()) {
          const got = {};
          for (const variant of ["A", "B"])
            got[variant] = await send(targets[variant], check, `1${variant}-check-${i}`);
          const found = {};
          compare(found, got.A, got.B);
          summary.checks.push({
            request: `${check.method ?? "GET"} ${check.url}`,
            A: got.A.answer,
            B: got.B.answer,
            differences: found,
          });
        }
    }
    await deployApp(path.resolve(build), "vinext", VARIANTS.A);
    if (ROUNDS % 2) await deployApp(path.resolve(build), "vinextEast", VARIANTS.A);
  } finally {
    for (const [file, run] of runs) fs.writeFileSync(file, JSON.stringify(run));
    fs.writeFileSync(`${base}.json`, JSON.stringify(summary));
    purse.close();
  }
  showDifferences(summary);
  console.log("\nIn half a minute, one after the other:");
  for (const file of files) console.log(`  node live/collect.mjs live/results/${file}`);
  console.log(`  node live/settings.mjs report --tag=${TAG}`);
}

function showDifferences({ differences, checks, n, rounds }) {
  console.log("\nWhat B answers differently, for the same request:");
  const show = (name, found, pairs) => {
    const list = Object.entries(found);
    if (!list.length) return console.log(`  ${name}: nothing`);
    console.log(`  ${name}`);
    for (const [field, { times, A, B, random }] of list)
      console.log(
        `    ${field}${pairs ? ` (${times} of ${pairs})` : ""}:`,
        random ? `differs both ways, so not because of the settings: ${A}, ${B}` : `${A} -> ${B}`,
      );
  };
  for (const [id, found] of Object.entries(differences))
    show(`${id} ${PAGES[id].url(0)}`, found, n * rounds);
  for (const { request, A, B, differences: found } of checks)
    show(`${request} (${A?.status ?? "error"}, ${B?.status ?? "error"})`, found);
}

const quantile = (list, p) => {
  const s = list.toSorted((a, b) => a - b);
  if (!s.length) return undefined;
  const at = p * (s.length - 1);
  return s[Math.floor(at)] + (s[Math.ceil(at)] - s[Math.floor(at)]) * (at % 1);
};
const median = (list) => quantile(list, 0.5);
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : undefined);
/** 95% interval of the median or mean, by drawing the values again (always the same draws). */
function interval(list, middle) {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const drawn = Array.from({ length: 4000 }, () =>
    middle(list.map(() => list[Math.floor(random() * list.length)])),
  );
  return [quantile(drawn, 0.025), quantile(drawn, 0.975)];
}

/** The requests of one file with the times from Cloudflare's logs, the cache Worker's included. */
function readRun(name) {
  const file = path.join(path.dirname(base), name);
  const run = JSON.parse(fs.readFileSync(file, "utf8"));
  const log = file.replace(/\.json$/, ".events.jsonl");
  const events = fs.existsSync(log)
    ? fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const invocations = events.filter((e) => e.kind === "invocation");
  const markers = new Map(events.filter((e) => e.kind === "marker").map((e) => [e.bench, e]));
  const traces = Map.groupBy(invocations, (e) => e.trace);
  const roots = invocations.filter(
    (e) => e.bench && e.service === "app" && e.entrypoint === "default",
  );
  const rooted = new Set(roots.map((e) => e.trace));
  const byBench = new Map(roots.map((e) => [e.bench, e]));
  // The first request for a page in an isolate costs far more CPU time. The lead-in counts for that.
  const known = new Set();
  const firstOfPage = new Set();
  for (const { bench } of roots.toSorted((a, b) => a.at - b.at)) {
    const key = `${markers.get(bench)?.isolate} ${bench.replace(/-w?\d+$/, "")}`;
    if (!known.has(key)) firstOfPage.add(bench);
    known.add(key);
  }
  const rows = [];
  for (const [page, s] of Object.entries(run.scenarios)) {
    // Part of the cache Worker is logged apart from the request that used it: spread its CPU time.
    const loose =
      invocations
        .filter((e) => !rooted.has(e.trace) && e.at >= s.measuredFrom && e.at <= s.to)
        .reduce((sum, e) => sum + e.cpu, 0) / s.n;
    for (const [i, client] of s.client.entries()) {
      const bench = `${TAG}-${run.round}${run.variant}-${page}-${i}`;
      const root = client ? byBench.get(bench) : undefined; // an error has no times
      rows.push({
        page,
        failed: !client,
        key: `${run.round}-${i}`,
        round: run.round,
        variant: run.variant,
        ...client,
        wall: root?.wall,
        cpu: root && traces.get(root.trace).reduce((sum, e) => sum + e.cpu, 0) + loose,
        isolate: markers.get(bench)?.isolate,
        later: markers.has(bench) && !firstOfPage.has(bench),
      });
    }
  }
  return { rows, logged: events.length > 0 };
}

function report() {
  const summary = JSON.parse(fs.readFileSync(`${base}.json`, "utf8"));
  const runs = summary.files.map(readRun);
  const rows = runs.flatMap((r) => r.rows);
  if (!runs.every((r) => r.logged))
    console.log("Some logs are missing: run live/collect.mjs first");
  const f = (x) =>
    x == null || Number.isNaN(x) ? "-" : Math.abs(x) < 10 ? x.toFixed(1) : x.toFixed(0);
  const change = (x) => (x == null ? "-" : `${x > 0 ? "+" : ""}${f(x)}`);
  const out = {};
  const line = (...cells) =>
    console.log(cells.map((c, i) => (i ? String(c).padStart(8) : c.padEnd(15))).join(" "));
  const table = (title, pick, middle) => {
    console.log(`\n${title}`);
    line("", "A", "B", "B - A", "95% low", "high", "round 1", "round 2", "pairs");
    for (const page of Object.keys(PAGES)) {
      const mine = rows.filter((r) => r.page === page && pick(r) != null);
      const of = (v) => mine.filter((r) => r.variant === v).map(pick);
      const [a, b] = [middle(of("A")), middle(of("B"))];
      const byKey = new Map(mine.filter((r) => r.variant === "A").map((r) => [r.key, pick(r)]));
      const pairs = mine
        .filter((r) => r.variant === "B" && byKey.has(r.key))
        .map((r) => ({ round: r.round, by: pick(r) - byKey.get(r.key) }));
      const by = (round) =>
        middle(pairs.filter((p) => !round || p.round === round).map((p) => p.by));
      const range = pairs.length
        ? interval(
            pairs.map((p) => p.by),
            middle,
          )
        : [undefined, undefined];
      const difference = by();
      (out[page] ??= {})[title.split(",")[0]] = { A: a, B: b, difference, range, n: pairs.length };
      line(page, f(a), f(b), ...[difference, ...range, by(1), by(2)].map(change), pairs.length);
    }
  };
  table("First byte here, ms: median, and median difference of the pairs", (r) => r.first, median);
  table("Whole answer here, ms: the same", (r) => r.end, median);
  table("Wall time inside the Worker, ms: the same (- where no Worker ran)", (r) => r.wall, median);
  table(
    "CPU time with the cache Worker's, ms: mean, and mean difference of the pairs",
    (r) => r.cpu,
    mean,
  );
  table(
    "CPU time without the first request for a page in each isolate, ms: the same",
    (r) => (r.later ? r.cpu : undefined),
    mean,
  );
  console.log(
    "\nThe intervals hold what differs from one pair to the next. Isolates and the two Workers differ" +
      "\ntoo: believe a difference only when both rounds show it.",
  );
  console.log(
    "\nWhere it ran: requests with a Worker's log, isolates, and the places the answers name",
  );
  for (const page of Object.keys(PAGES))
    for (const variant of ["A", "B"]) {
      const mine = rows.filter((r) => r.page === page && r.variant === variant);
      const places = {};
      for (const r of mine.filter((r) => r.first)) {
        const place = r.region ?? `no region, in through ${r.colo}`;
        places[place] = (places[place] ?? 0) + 1;
      }
      const ran = mine.filter((r) => r.wall != null).length;
      const isolates = new Set(mine.map((r) => r.isolate).filter(Boolean)).size;
      const fresh = mine.filter((r) => r.fresh).length;
      const failed = mine.filter((r) => r.failed).length;
      (out[page].where ??= {})[variant] = { n: mine.length, ran, isolates, places, fresh, failed };
      console.log(
        `${page.padEnd(15)} ${variant}  ${ran} of ${mine.length}, ${isolates} isolates `,
        JSON.stringify(places),
        fresh ? `${fresh} on a new connection` : "",
        failed ? `${failed} ERRORS, left out` : "",
      );
    }
  showDifferences(summary);
  fs.writeFileSync(`${base}-report.json`, JSON.stringify(out, null, 1));
}

if (process.argv[2] === "report") report();
else {
  if (plan.cloudflare > MAX_PLAN)
    throw new Error(`${plan.cloudflare} requests: this script may send ${MAX_PLAN} at most`);
  console.log(
    `${ROUNDS} rounds, ${WARM} + ${N} requests for each of ${pages.length} pages to A and B:`,
    `at most ${plan.cloudflare} counted requests to Cloudflare, $${price(plan).toFixed(4)}`,
  );
  if (process.argv.includes("--yes")) await measure();
  else console.log("Add --yes to send them");
}
