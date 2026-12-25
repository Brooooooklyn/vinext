#!/usr/bin/env node
// The first visitors after a deployment: how much sooner do they get a page when the Worker loads
// its page code while the isolate starts ("eager") instead of during the first request ("lazy",
// what vinext does)?
//
//   node live/coldpairs.mjs --build=<folder> [--pairs=30] [--wait=20] [--first-id=1001] [--yes]
//   node live/collect.mjs <results file>        for both files, half a minute later: the CPU times
//   node live/coldpairs.mjs report <results file> <results file> [--json=out.json]
//
// <folder> is a finished app as for live/hosts.mjs; it stays as it is. Without --yes the script
// only prints its plan. It writes results/coldpairs-<target>-<time>.json, one file per name, or to
// another folder with --out=<folder>.
//
// Each pair deploys lazy to one name and eager to the other at the same time, and swaps the names
// for the next pair. A deployment gives new isolates. After --wait seconds both get, at the same
// time, a static file, which opens the connection without starting the Worker, and then four
// product pages one after the other. The script never asks whether the new version is there: that
// would start the Worker. Instead each answer says which version it came from
// (live/marker-eager.js), and the report drops a pair with an answer from an old version.
//
// Both names keep the last pair's version afterwards: deploy the normal build again.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { subscribe } from "node:diagnostics_channel";
import { left, price, reserve } from "./budget.mjs";
import { deployApp, hide, origin } from "./hosts.mjs";

const LIVE = import.meta.dirname;
const TARGETS = ["vinext", "vinextEast"];
const VARIANTS = ["lazy", "eager"];
const REQUESTS = 4;
/** Calls to the mock API that one product page makes. They run on Cloudflare too. */
const CALLS = 3;
const MAX_REQUESTS = 1100;
/** Without a pause, fetch() opens a second connection: the first one still counts as busy. */
const PAUSE_MS = 40;
const perPair = 2 * (1 + REQUESTS * (1 + CALLS));
const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What the normal build loads during the first request for a product page: the two stages, the
 * page, the code that makes the HTML, and the parts of the page that also run in the browser. These
 * import the rest. Found by listing the modules that ran in workerd before and during that request.
 */
const EAGER = [
  "_virtual_vinext-request-stage",
  "_virtual_vinext-response-stage",
  "app/products/[id]/page.tsx",
  "ssr/index",
  ...[
    "app-router-scroll",
    "error-boundary",
    "layout-segment-context",
    "client-page-root",
    "streamed-icons",
    "route-fonts",
    "AddToCart",
    "BuyBox",
  ].map((name) => `ssr/_next/static/${name}`),
];
function eagerModules(bundle) {
  const files = fs.readdirSync(bundle, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(bundle, ".vite/manifest.json"), "utf8"));
  return EAGER.map((name) => {
    if (manifest[name]) return manifest[name].file;
    // The build adds eight characters to most names.
    const found = files.filter(
      (f) => f.startsWith(name) && /^(-[\w-]{8})?\.js$/.test(f.slice(name.length)),
    );
    if (found.length !== 1) throw new Error(`${found.length} files for ${name} in ${bundle}`);
    return found[0];
  });
}
/** Two copies of the build, work/lazy and work/eager. Only bundle/eager-modules.js differs. */
export function prepare(build, work) {
  const eager = eagerModules(path.join(build, "bundle"));
  for (const variant of VARIANTS) {
    const folder = path.join(work, variant);
    fs.cpSync(build, folder, {
      recursive: true,
      filter: (file) => path.basename(file) !== ".wrangler",
    });
    const bundle = path.join(folder, "bundle");
    fs.copyFileSync(path.join(LIVE, "marker-eager.js"), path.join(bundle, "marker-eager.js"));
    const list = eager.map((file) => `import ${JSON.stringify(`./${file}`)};\n`).join("");
    fs.writeFileSync(
      path.join(bundle, "eager-modules.js"),
      variant === "eager" ? list : "export {};\n",
    );
  }
  const css = fs
    .readdirSync(path.join(build, "assets/_next/static"), { recursive: true })
    .filter((file) => file.endsWith(".css"))
    .sort()[0];
  if (!css) throw new Error("The build has no style sheet to open the connection with");
  return { eager, file: `/_next/static/${css}` };
}
export const useMarker = (config) => {
  config.main = "bundle/marker-eager.js";
};

async function run() {
  const pairs = Number(arg("pairs", 30));
  const wait = Number(arg("wait", 20));
  const firstId = Number(arg("first-id", 1001));
  const out = path.resolve(arg("out", path.join(LIVE, "results")));
  if (!arg("build")) throw new Error("--build=<folder> is missing");
  const build = path.resolve(arg("build"));
  if (!(pairs >= 1 && wait >= 0)) throw new Error("--pairs and --wait need numbers");
  if (!(firstId >= 1 && firstId + pairs * REQUESTS <= 2001))
    throw new Error("There are only 2,000 products");
  const plan = { cloudflare: pairs * perPair };
  if (plan.cloudflare > MAX_REQUESTS)
    throw new Error(`${plan.cloudflare} requests: this run may send ${MAX_REQUESTS} at most`);
  const pages = 2 * pairs * REQUESTS;
  const minutes = Math.ceil((pairs * (wait + 12)) / 60);
  console.log(
    `${pairs} pairs: ${2 * pairs} deployments and ${plan.cloudflare} requests to Cloudflare\n` +
      `(${2 * pairs} static files, ${pages} pages, ${pages * CALLS} calls to the mock API).\n` +
      `At most $${price(plan).toFixed(4)}, about ${minutes} minutes. ` +
      `${left().cloudflare} requests are left before this run.`,
  );
  if (!process.argv.includes("--yes")) return console.log("Only the plan. Add --yes to run it.");

  const purse = reserve(plan);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "coldpairs-"));
  process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
  const { eager, file } = prepare(build, work);
  console.log(`eager loads ${eager.length} modules, and their imports, while the isolate starts`);
  console.log("ms to the first byte, and in brackets which request of its isolate it was:");

  // A request that needs a new connection would take longer for another reason.
  const connections = {};
  subscribe("undici:client:connected", ({ connectParams: { host, hostname, servername } }) => {
    for (const target of TARGETS)
      if ([host, hostname, servername].includes(new URL(origin(target)).host))
        connections[target] = (connections[target] ?? 0) + 1;
  });

  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, "-");
  const tag = Date.now().toString(36);
  const runs = Object.fromEntries(
    TARGETS.map((target) => [
      target,
      { target, startedAt, wait, planned: pairs, deployed: [], scenarios: {} },
    ]),
  );
  const fileOf = (target) => path.join(out, `coldpairs-${target}-${stamp}.json`);
  const save = () => {
    fs.mkdirSync(out, { recursive: true });
    for (const target of TARGETS)
      fs.writeFileSync(fileOf(target), JSON.stringify(runs[target], null, 1));
  };

  const errors = {}; // for each name: the other one's good answers must not hide them
  let stop;
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => (stop ??= new Error("Interrupted: stopping")));
  async function get(target, url, bench, calls) {
    if (stop) throw stop;
    purse.spend("cloudflare", 1 + calls);
    const before = connections[target] ?? 0;
    const start = performance.now();
    const row = { bench, path: url };
    try {
      const res = await fetch(origin(target) + url, {
        redirect: "manual",
        headers: { "user-agent": "bizbench/1.0", "x-bench-id": bench },
        signal: AbortSignal.timeout(30_000),
      });
      row.first = +(performance.now() - start).toFixed(1);
      row.bytes = (await res.arrayBuffer()).byteLength;
      row.total = +(performance.now() - start).toFixed(1);
      row.status = res.status;
      row.newConnection = (connections[target] ?? 0) > before;
      const [isolate, count, version] = res.headers.get("x-bench-isolate")?.split(" ") ?? [];
      if (version) Object.assign(row, { isolate, count: Number(count), version });
      if (res.headers.get("x-vercel-mitigated"))
        stop = new Error("The host asks for proof of a browser: stopping");
    } catch (error) {
      row.error = hide(error.cause?.message ?? error.message);
    }
    errors[target] = row.status === 200 ? 0 : (errors[target] ?? 0) + 1;
    if (errors[target] >= 3)
      stop ??= new Error(
        `Three errors in a row, the last at ${url}: ${row.error ?? row.status}: stopping`,
      );
    return row;
  }
  /** One side of a pair. Both sides ask for the same products, new ones for each pair. */
  async function visit({ variant, target, version }, pair) {
    const id = `cp-${tag}-${pair}-${variant}`;
    const from = Date.now();
    const side = { variant, version, n: REQUESTS, from, to: from, requests: [] };
    runs[target].scenarios[`pair-${pair}`] = side;
    try {
      side.file = await get(target, file, `${id}-file`, 0);
      if (side.file.version) stop ??= new Error("The static file started the Worker: stopping");
      for (let i = 0; i < REQUESTS; i++) {
        await sleep(PAUSE_MS);
        const url = `/products/${firstId + pair * REQUESTS + i}`;
        side.requests.push(await get(target, url, `${id}-${i + 1}`, CALLS));
      }
    } finally {
      side.to = Date.now();
    }
  }

  let failed = 0;
  try {
    for (let pair = 0; pair < pairs; pair++) {
      if (stop) throw stop;
      const sides = VARIANTS.map((variant, i) => ({ variant, target: TARGETS[(i + pair) % 2] }));
      const done = await Promise.allSettled(
        sides.map((s) => deployApp(path.join(work, s.variant), s.target, useMarker)),
      );
      const bad = done.filter((d) => d.status === "rejected");
      if (bad.length) {
        for (const { reason } of bad)
          console.log(`pair ${pair} left out, not deployed: ${hide(reason.message)}`);
        if (++failed >= 3) throw new Error("Three pairs in a row were not deployed: stopping");
        continue;
      }
      failed = 0;
      for (const [i, side] of sides.entries()) {
        side.version = done[i].value;
        const { variant, target, version } = side;
        runs[target].deployed.push({ pair, variant, version, at: Date.now() });
      }
      save();
      await sleep(wait * 1000);
      const visits = await Promise.allSettled(sides.map((side) => visit(side, pair)));
      save();
      console.log(
        `pair ${pair}`.padEnd(8),
        ...sides.map(({ variant, target, version }) => {
          const { requests } = runs[target].scenarios[`pair-${pair}`];
          const old = requests.some((r) => r.status === 200 && r.version !== version);
          const ms = (r) => (r.status === 200 ? r.first.toFixed(0) : (r.status ?? "error"));
          const times = requests.map((r) => `${ms(r)} (${r.count ?? "?"})`);
          return `${variant} ${times.join(", ")}${old ? " OLD VERSION" : ""}`.padEnd(50);
        }),
      );
      const broken = visits.find((v) => v.status === "rejected");
      if (stop || broken) throw stop ?? broken.reason;
    }
  } finally {
    save();
    purse.close();
    for (const target of TARGETS) console.log(fileOf(target));
  }
}

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const quantile = (list, p) => {
  const s = [...list].sort((a, b) => a - b);
  const at = p * (s.length - 1);
  const low = s[Math.floor(at)];
  return low + (s[Math.ceil(at)] - low) * (at % 1);
};
const median = (list) => quantile(list, 0.5);
/** Draws the pairs again at random 5,000 times (always the same draws): the middle 95% of it. */
function interval(list, statistic) {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const drawn = Array.from({ length: 5000 }, () =>
    statistic(list.map(() => list[Math.floor(random() * list.length)])),
  );
  return [quantile(drawn, 0.025), quantile(drawn, 0.975)];
}

/** CPU and wall time of each request from Cloudflare's logs; CPU with that of the cache Worker. */
function addLogs(file, run) {
  const events = file.replace(/\.json$/, ".events.jsonl");
  if (!fs.existsSync(events)) return false;
  const lines = fs.readFileSync(events, "utf8").split("\n").filter(Boolean);
  const invocations = lines.map((l) => JSON.parse(l)).filter((e) => e.kind === "invocation");
  const traces = Map.groupBy(invocations, (e) => e.trace);
  const roots = invocations.filter(
    (e) => e.bench && e.service === "app" && e.entrypoint === "default",
  );
  const byBench = new Map(roots.map((e) => [e.bench, e]));
  const rooted = new Set(roots.map((e) => e.trace));
  for (const side of Object.values(run.scenarios)) {
    // What the cache Worker did under a trace of its own is spread over the pair's requests.
    const loose = invocations
      .filter((e) => !rooted.has(e.trace) && e.at >= side.from && e.at <= side.to + 1000)
      .reduce((sum, e) => sum + e.cpu, 0);
    for (const row of side.requests) {
      const root = byBench.get(row.bench);
      if (!root) continue;
      const own = traces.get(root.trace).reduce((sum, e) => sum + e.cpu, 0);
      row.cpu = own + loose / side.requests.length;
      row.wall = root.wall;
    }
  }
  return true;
}

function report(files) {
  if (files.length !== 2) throw new Error("report needs the two results files of one run");
  const runs = files.map((file) => JSON.parse(fs.readFileSync(file, "utf8")));
  if (runs[0].startedAt !== runs[1].startedAt || runs[0].target === runs[1].target)
    throw new Error("These two files are not from one run");
  const logs = files.map((file, i) => addLogs(file, runs[i])).every(Boolean);

  const dropped = {
    "an error": 0,
    "not finished": 0,
    "an answer from an old version": 0,
    "a new connection in the middle": 0,
  };
  const used = [];
  const names = new Set(runs.flatMap((run) => Object.keys(run.scenarios)));
  for (const name of names) {
    const sides = runs.map(({ scenarios, target }) => ({ ...scenarios[name], target }));
    const pair = Object.fromEntries(VARIANTS.map((v) => [v, sides.find((s) => s.variant === v)]));
    const both = Object.values(pair);
    const rows = both.flatMap((s) => s?.requests ?? []);
    if (rows.some((r) => r.status !== 200)) dropped["an error"]++;
    else if (both.some((s) => s?.requests.length !== REQUESTS)) dropped["not finished"]++;
    else if (both.some((s) => s.requests.some((r) => r.version !== s.version)))
      dropped["an answer from an old version"]++;
    else if (rows.some((r) => r.newConnection)) dropped["a new connection in the middle"]++;
    else used.push(pair);
  }
  const planned = runs[0].planned ?? names.size;
  console.log(
    `${planned} pairs planned, ${names.size} sent, ${used.length} used. Dropped after sending:`,
  );
  for (const [reason, n] of Object.entries(dropped)) console.log(`  ${n} for ${reason}`);
  if (!used.length) return;

  const count = (variant, from, to, test) => {
    const rows = used.flatMap((pair) => pair[variant].requests.slice(from, to));
    return `${variant} ${rows.filter(test).length} of ${rows.length}`;
  };
  const both = (...args) => VARIANTS.map((variant) => count(variant, ...args)).join(", ");
  console.log(`Request 1 was not the first of its isolate: ${both(0, 1, (r) => r.count !== 1)}`);
  console.log(`Requests 2-4 that came to a new isolate: ${both(1, 4, (r) => r.count === 1)}`);

  const table = {};
  const f = (x) => (Math.abs(x) < 9.95 ? x.toFixed(1) : x.toFixed(0));
  const range = (r) => `(${f(r[0])} to ${f(r[1])})`;
  function show(label, pairs, field) {
    console.log(`\n${label}`);
    console.log(
      `${"".padEnd(12)}${"pairs".padStart(5)}${"lazy".padStart(8)}${"eager".padStart(8)}   ` +
        `${"median difference".padEnd(26)}mean difference`,
    );
    for (let i = 0; i < REQUESTS; i++) {
      const values = pairs
        .map((pair) => VARIANTS.map((variant) => pair[variant].requests[i][field]))
        .filter((v) => v.every((x) => x != null));
      if (!values.length) continue;
      const differences = values.map((v) => v[1] - v[0]);
      const [lazy, eager] = [0, 1].map((side) => values.map((v) => v[side]));
      const row = {
        n: values.length,
        lazy: median(lazy),
        eager: median(eager),
        lazyMean: mean(lazy),
        eagerMean: mean(eager),
        median: median(differences),
        medianRange: interval(differences, median),
        mean: mean(differences),
        meanRange: interval(differences, mean),
      };
      (table[label] ??= {})[`request ${i + 1}`] = row;
      console.log(
        `request ${i + 1}`.padEnd(12) +
          String(row.n).padStart(5) +
          f(row.lazy).padStart(8) +
          f(row.eager).padStart(8) +
          `   ${`${f(row.median)} ${range(row.medianRange)}`.padEnd(26)}` +
          `${f(row.mean)} ${range(row.meanRange)}`,
      );
    }
  }
  console.log(
    "\nAll times in ms. lazy and eager: the median. Difference: eager minus lazy in each pair." +
      "\nBelow 0 eager is faster. In brackets: the 95% interval, from drawing the pairs again.",
  );
  show("First byte at the client, network included", used, "first");
  show("Whole answer at the client, network included", used, "total");
  const cold = used.filter((pair) => VARIANTS.every((v) => pair[v].requests[0].count === 1));
  if (cold.length && cold.length < used.length)
    show("First byte, only pairs where both request 1 were the first of an isolate", cold, "first");
  // To see that name and place don't matter.
  for (const target of TARGETS) {
    const some = used.filter((pair) => pair.eager.target === target);
    if (some.length) show(`First byte, only pairs with eager on ${target}`, some, "first");
  }
  if (logs) {
    show("CPU time from Cloudflare's log. The start of the isolate may not be in it", used, "cpu");
    show("Time inside the Worker from Cloudflare's log, waits for the API included", used, "wall");
  } else console.log("\nNo CPU times: run live/collect.mjs with both files first.");
  const json = arg("json");
  if (json) {
    const pairs = { planned, sent: names.size, used: used.length, dropped };
    fs.writeFileSync(json, JSON.stringify({ pairs, table }, null, 1));
  }
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "report") report(rest.filter((a) => !a.startsWith("--")));
    else await run();
  } catch (error) {
    console.error(hide(error.message));
    process.exitCode = 1;
  }
}
