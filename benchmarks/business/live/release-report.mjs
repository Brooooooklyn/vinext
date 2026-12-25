#!/usr/bin/env node
// Compares one run on Next.js + Vercel with one on vinext + Workers, both from live/run.mjs. Older runs
// of live/measure.mjs and live/ab.mjs work too.
//
//   node live/release-report.mjs <next run>.json <vinext run>.json
//                                [--before=<older summary>] [--json=<summary>]
//
// The logs of the vinext run must have been downloaded (live/collect.mjs). --json writes the summary that
// a later release gives to --before.
import fs from "node:fs";
import path from "node:path";

const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const quantile = (list, p) => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const at = p * (s.length - 1);
  const low = s[Math.floor(at)];
  return low + (s[Math.ceil(at)] - low) * (at % 1);
};
const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
/** t value of a 95% interval, for a spread that comes from n + 1 independent parts. */
const t95 = (n) =>
  [12.7, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23][n - 1] ?? 1.96 + 2.5 / n;
/** Half of the 95% interval of a sum of independent parts, each given as its distance from the mean. */
const halfOf = (parts) => {
  const n = parts.length - 1;
  return n < 1 ? null : t95(n) * Math.sqrt((parts.reduce((a, x) => a + x * x, 0) * (n + 1)) / n);
};
const partsOf = new WeakMap(); // the result of dist() => isolate => its part of the mean
/**
 * Mean, median, and half of the 95% interval of the mean. `isolates` names the isolate of each number.
 * In the logs an isolate that is slow on one page is slow on all, so the answers of one isolate are one
 * part together. Taken as independent, they would give an interval that is too narrow.
 */
const dist = (l, isolates = []) => {
  const middle = mean(l);
  const parts = new Map();
  for (const [i, x] of l.entries()) {
    const key = isolates[i] ?? Symbol();
    parts.set(key, (parts.get(key) ?? 0) + (x - middle) / l.length);
  }
  const half = l.length < 3 ? null : halfOf([...parts.values()]);
  const out = { n: l.length, mean: middle, half, median: quantile(l, 0.5) };
  partsOf.set(out, parts);
  return out;
};
/** Time covered by at least one interval: calls at the same time count once. */
const union = (spans) => {
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
};
const measured = (id, bench) => new RegExp(`^${id}-\\d+$`).test(bench ?? "");
const firstByte = (s) =>
  quantile(
    s.client.map((c) => c?.[0]),
    0.5,
  );

/** Next.js: its own records of each request, and the CPU time of the process before and after. */
function readNext(run) {
  const out = {};
  for (const [id, s] of Object.entries(run.scenarios)) {
    const rows = (s.probe?.records ?? []).filter((r) => measured(id, r.id));
    const request = dist(rows.map((r) => r.cpuMs));
    // Like `process` in live/analyse.mjs, which report/data.mjs publishes as cpuMeanVercel. The second
    // probe is part of it. Requests that another process answered are not in rows.
    const sameProcess = s.before && s.probe && s.before.instance === s.probe.instance;
    const process =
      rows.length && sameProcess ? (s.probe.cpuMs - s.before.cpuMs) / (rows.length + 1) : null;
    out[id] = {
      cdn: !rows.length && Object.keys(s.seen).every((k) => k.endsWith("HIT")),
      missing: rows.length ? s.n - rows.length : 0,
      cpu: {
        ...request,
        mean: process ?? request.mean,
        from: process == null ? "requests" : "process",
      },
      server: quantile(
        rows.map(
          (r) =>
            r.wallMs -
            union(
              r.calls
                .filter((c) => c[0] === "backend")
                .map((c) => [c[2], Math.min(c[3], r.wallMs)]),
            ),
        ),
        0.5,
      ),
      firstByte: firstByte(s),
    };
  }
  return out;
}

// CPU is measured without traces, so the wait for the mock API comes from an earlier run with traces.
const waitsFile = path.join(import.meta.dirname, "../report/data/live.json");
const waits = new Map(
  fs.existsSync(waitsFile) ? readJson(waitsFile).rows.map((r) => [r.id, r.workersApi]) : [],
);
/** vinext: Cloudflare's log of each run of a Worker, and which isolate (copy of the app) answered. */
function readVinext(run, file) {
  const log = file.replace(/\.json$/, ".events.jsonl");
  const events = fs.existsSync(log)
    ? fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  const invocations = events.filter((e) => e.kind === "invocation");
  const isolates = new Map(
    events.filter((e) => e.kind === "marker").map((e) => [e.bench, e.isolate]),
  );
  const traces = Map.groupBy(invocations, (e) => e.trace);
  const isRoot = (e) => e.bench && e.service === "app" && e.entrypoint === "default";
  const rooted = new Set(invocations.filter(isRoot).map((e) => e.trace));
  const out = {};
  for (const [id, s] of Object.entries(run.scenarios)) {
    // Some runs of the cache Worker belong to no request in the log: spread their CPU over the requests.
    const loose =
      invocations
        .filter((e) => !rooted.has(e.trace) && e.at >= s.from && e.at <= s.to)
        .reduce((a, e) => a + (e.cpu ?? 0), 0) / s.n;
    const rows = invocations
      .filter((e) => isRoot(e) && new RegExp(`^${id}-w?\\d+$`).test(e.bench))
      .sort((a, b) => a.at - b.at)
      .map((e) => ({
        lead: !measured(id, e.bench),
        isolate: isolates.get(e.bench),
        cpu: loose + traces.get(e.trace).reduce((a, x) => a + (x.cpu ?? 0), 0),
        wall: e.wall,
      }));
    const of = (list) =>
      dist(
        list.map((r) => r.cpu),
        list.map((r) => r.isolate),
      );
    /** Splits measured requests into the first one of this page in an isolate and the later ones. */
    const split = (all) => {
      const warm = new Set();
      const [first, later] = [[], []];
      for (const r of all) {
        if (!r.isolate) continue;
        if (!r.lead) (warm.has(r.isolate) ? later : first).push(r);
        warm.add(r.isolate);
      }
      return { first: of(first), later: of(later) };
    };
    const counted = rows.filter((r) => !r.lead);
    // The waits were measured in us-east-1. A Worker that ran elsewhere, near its client, waits longer.
    const near = (s.client ?? []).some((r) => String(r[2]).startsWith("remote-"));
    const wait = near || !waits.get(id) ? waits.get(id) : null;
    out[id] = {
      cpu: of(counted),
      ...split(rows),
      withoutLead: split(counted),
      missing: s.n - counted.length,
      missingLead: Math.max(0, (s.warm ?? run.warm ?? 0) - (rows.length - counted.length)),
      server:
        counted.length && wait != null
          ? Math.max(
              0,
              quantile(
                counted.map((r) => r.wall),
                0.5,
              ) - wait,
            )
          : null,
      firstByte: firstByte(s),
    };
  }
  return out;
}

const NEXT = "Next.js";
/** Geometric mean of vinext / Next.js, with its 95% interval where the parts have one. */
function ratio(rows, pick) {
  const parts = rows
    .map(({ next, vinext }) => pick(next, vinext))
    .filter(([a, b]) => a?.mean > 0 && b?.mean > 0);
  if (!parts.length) return null;
  const logs = parts.map(([a, b]) => Math.log(b.mean / a.mean));
  // The error of a logarithm is the relative error of the number. An isolate of vinext answers many
  // pages: its parts of their errors add up first.
  const isolates = new Map();
  for (const [, b] of parts)
    for (const [key, part] of partsOf.get(b) ?? [])
      isolates.set(key, (isolates.get(key) ?? 0) + part / b.mean);
  const known = parts.every(([a, b]) => a.half != null && b.half != null);
  const errors = parts.map(([a]) => a.half / a.mean);
  const error = known
    ? Math.hypot(...errors, halfOf([...isolates.values()]) ?? NaN) / parts.length
    : NaN;
  const at = (x) => Math.exp(mean(logs) + x);
  return {
    requests: parts.length,
    times: at(0),
    ...(Number.isFinite(error) ? { low: at(-error), high: at(error) } : {}),
  };
}
const plain = (v) => ({ mean: v });
const RATIOS = {
  cpu: ["CPU time, all requests", (a, b) => [a.cpu, b.cpu]],
  first: ["CPU time, first request of the page in an isolate", (a, b) => [a.cpu, b.first]],
  later: ["CPU time, later requests", (a, b) => [a.cpu, b.later]],
  server: [
    "time in the server without the API calls",
    (a, b) => [plain(a.server), plain(b.server)],
  ],
  firstByte: [
    "first byte at the client, network included",
    (a, b) => [plain(a.firstByte), plain(b.firstByte)],
  ],
};
const ratios = (rows) =>
  Object.fromEntries(Object.entries(RATIOS).map(([key, [, pick]]) => [key, ratio(rows, pick)]));

const f = (v, digits = v != null && Math.abs(v) < 10 ? 1 : 0) =>
  v == null ? "–" : v.toFixed(digits);
const cpuText = (d) => (d?.mean == null ? "–" : `${f(d.mean)} ± ${f(d.half)}`);
const table = (head, rows) => {
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  for (const r of [head, ...rows])
    console.log(r.map((c, i) => (i ? c.padStart(width[i]) : c.padEnd(width[i]))).join("  "));
};
const timesText = (r) =>
  r
    ? `${r.times.toFixed(2)}×${r.low ? ` (${r.low.toFixed(2)} to ${r.high.toFixed(2)})` : ""}, ${r.requests} kinds of request`
    : "–";

if (import.meta.main) {
  if (files.length !== 2) throw new Error("release-report.mjs <next run>.json <vinext run>.json");
  const runs = files.map(readJson);
  if (runs[0].target !== "next" || runs[1].target === "next")
    throw new Error("First the run on Next.js, then the one on vinext");
  const next = readNext(runs[0]);
  const vinext = readVinext(runs[1], files[1]);
  const ids = Object.keys(vinext).filter((id) => next[id]);
  const rows = ids.map((id) => ({ id, next: next[id], vinext: vinext[id] }));
  const summary = {
    runs: files.map((file) => path.basename(file)),
    startedAt: runs.map((r) => r.startedAt),
    scenarios: Object.fromEntries(rows.map(({ id, ...sides }) => [id, sides])),
    ratios: ratios(rows),
  };

  console.log("CPU ms per request: mean ± half of its 95% interval; median; number of requests\n");
  table(
    [
      "",
      NEXT,
      "median",
      "n",
      "vinext",
      "median",
      "n",
      "first in isolate",
      "n",
      "later",
      "n",
      "times",
    ],
    rows.map(({ id, next: a, vinext: b }) => [
      id,
      a.cdn ? "CDN" : `${cpuText(a.cpu)}${a.cpu.from === "requests" && a.cpu.n ? "*" : ""}`,
      f(a.cpu.median),
      String(a.cpu.n),
      cpuText(b.cpu),
      f(b.cpu.median),
      String(b.cpu.n),
      cpuText(b.first),
      String(b.first.n),
      cpuText(b.later),
      String(b.later.n),
      a.cpu.mean && b.cpu.mean ? `${(b.cpu.mean / a.cpu.mean).toFixed(2)}×` : "–",
    ]),
  );
  console.log(`
${NEXT}: the mean is the CPU time of the whole process between the two probes, divided by the requests
(the second probe included). The published tables use the same number (cpuMeanVercel). The interval, the
median and n come from the records of the single requests (cpuMs), which miss the work before and after a
request. They come from a process that is already warm, on one machine.${rows.some((r) => r.next.cpu.n && r.next.cpu.from === "requests") ? "\n* The two probes met different processes, so this mean comes from the records too: mostly 1 to 3 ms too low." : ""}
vinext: all runs of the app and its cache Worker for a request. An isolate is one running copy of the app.
"First" is the first request for a page in an isolate; lead-in requests have warmed it up, but are not
counted themselves. The mean of all requests lies between the two, and the more requests a run sends, the
nearer to the later ones. CDN: answered without starting a function.
The intervals: machines differ, so the answers of one isolate count as one part. Another day is not in them.`);
  const all = (key) => ids.reduce((a, id) => a + vinext[id][key], 0);
  if (ids.every((id) => !vinext[id].cpu.n))
    console.log("There are no logs for the vinext run: run live/collect.mjs, then this again.");
  else if (all("missing") || all("missingLead"))
    console.log(
      `Not in the logs: ${all("missing")} measured and ${all("missingLead")} lead-in requests to vinext. ` +
        `Without a lead-in\nrequest, a later request can pass for the first one.`,
    );

  const others = ids.filter((id) => next[id].missing);
  if (others.length)
    console.log(
      `${NEXT}: another process answered some requests, which are left out: ` +
        others.map((id) => `${id} ${next[id].missing}`).join(", "),
    );

  console.log("\nTimes in ms, medians\n");
  table(
    ["", "in the server*: Next.js", "vinext", "first byte: Next.js", "vinext"],
    rows.map(({ id, next: a, vinext: b }) => [
      id,
      a.cdn ? "CDN" : f(a.server),
      f(b.server),
      f(a.firstByte),
      f(b.firstByte),
    ]),
  );
  console.log(`
* Without the wait for the mock API, which is farther from Vercel. ${NEXT}: measured in each request; work done
while a call was open is left out with it, so this is on the low side for pages with calls. vinext: the
median time of the Worker, work after the answer included, minus the median wait of 22 December 2026
(workersApi in report/data/live.json), and left out for pages with calls if the Worker ran without a
fixed region. The first byte is seen from the machine that ran the test.`);

  console.log(`\nvinext / ${NEXT}, geometric means (below 1: vinext needs less), 95% interval`);
  for (const [key, [label]] of Object.entries(RATIOS))
    console.log(`  ${label.padEnd(50)} ${timesText(summary.ratios[key])}`);
  const old = ["first", "later"].map((key) => ratio(rows, (a, b) => [a.cpu, b.withoutLead[key]]));
  if (old[0] && old[1]) {
    summary.ratios.withoutLead = { first: old[0].times, later: old[1].times };
    console.log(
      `  As in the report of 25 December 2026, where lead-in requests did not count as warming: first ${old[0].times.toFixed(2)}×, later ${old[1].times.toFixed(2)}×`,
    );
  }
  const only = Object.entries({ [NEXT]: next, vinext }).flatMap(([name, side]) =>
    Object.keys(side)
      .filter((id) => !ids.includes(id))
      .map((id) => `${id} (only ${name})`),
  );
  for (const [i, name] of [NEXT, "vinext"].entries())
    for (const [id, why] of Object.entries(runs[i].skipped ?? {}))
      console.log(`Left out on ${name}: ${id}, ${why}`);
  if (only.length) console.log(`Not compared: ${only.join(", ")}`);

  if (arg("before")) {
    const before = readJson(arg("before"));
    const both = rows.filter((r) => before.scenarios[r.id]);
    /** "a → b, change", with "clear" when the 95% interval of the difference leaves out zero. */
    const change = (a, b) => {
      if (a?.mean == null || b?.mean == null) return ["–", "–", ""];
      if (a.from !== b.from) return ["measured in two ways (*)", "–", ""];
      const error = Math.hypot(a.half ?? NaN, b.half ?? NaN);
      return [
        `${f(a.mean)} → ${f(b.mean)}`,
        `${b.mean > a.mean ? "+" : ""}${((b.mean / a.mean - 1) * 100).toFixed(0)}%`,
        Math.abs(b.mean - a.mean) > error ? "clear" : "",
      ];
    };
    console.log(`\nChange of the mean CPU ms since ${before.startedAt[1].slice(0, 10)}\n`);
    table(
      ["", NEXT, "", "", "vinext", "", "", "vinext, later requests", "", ""],
      both.map(({ id, next: a, vinext: b }) => [
        id,
        ...change(before.scenarios[id].next.cpu, a.cpu),
        ...change(before.scenarios[id].vinext.cpu, b.cpu),
        ...change(before.scenarios[id].vinext.later, b.later),
      ]),
    );
    console.log(
      '\n"clear": the 95% interval of the difference leaves out zero. About one row in 20 is "clear" by chance, and more\nif the hosts were faster or slower on that day: look at how Next.js changed, which should be little.',
    );
    const then = ratios(both.map(({ id }) => before.scenarios[id]));
    const now = ratios(both);
    console.log(`\nvinext / ${NEXT}, over the ${both.length} scenarios of both dates`);
    for (const [key, [label]] of Object.entries(RATIOS))
      if (then[key] && now[key])
        console.log(
          `  ${label.padEnd(50)} ${then[key].times.toFixed(2)}× → ${now[key].times.toFixed(2)}×`,
        );
  }
  if (arg("json")) {
    fs.writeFileSync(arg("json"), `${JSON.stringify(summary, null, 1)}\n`);
    console.log(`\nSummary for --before: ${arg("json")}`);
  }
}
