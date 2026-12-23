#!/usr/bin/env node
// Compares the two Workers of live/ab.mjs from Cloudflare's logs (collect.mjs has downloaded them).
//   node live/ab-report.mjs <results/ab-vinextEast-....json> <results/ab-vinext-....json> [--json=out.json]
// CPU time is the sum of all invocations of a request, the store's included; wall time is the app's own
// invocation, so it holds the waits for the store and the mock API, but no network to the visitor.
import fs from "node:fs";

const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const json = process.argv.find((a) => a.startsWith("--json="))?.slice(7);
const quantile = (list, p) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null;
};
const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
const dist = (l) => ({
  n: l.length,
  min: quantile(l, 0),
  p50: quantile(l, 0.5),
  p90: quantile(l, 0.9),
  mean: mean(l),
});

function read(file) {
  const run = JSON.parse(fs.readFileSync(file, "utf8"));
  const events = fs
    .readFileSync(file.replace(/\.json$/, ".events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const invocations = events.filter((e) => e.kind === "invocation");
  const markers = new Map(events.filter((e) => e.kind === "marker").map((e) => [e.bench, e]));
  const traces = Map.groupBy(invocations, (e) => e.trace);
  const isRoot = (e) => e.bench && e.service === "app" && e.entrypoint === "default";
  const rooted = new Set(invocations.filter(isRoot).map((e) => e.trace));
  const rows = [];
  for (const [id, s] of Object.entries(run.scenarios)) {
    // The cached entrypoint of the store has traces of its own: spread its CPU over the requests.
    const loose =
      invocations
        .filter((e) => e.scenario === id && !rooted.has(e.trace) && e.at >= s.from && e.at <= s.to)
        .reduce((a, e) => a + e.cpu, 0) / s.n;
    for (const root of invocations.filter(
      (e) => isRoot(e) && new RegExp(`^${id}-\\d+$`).test(e.bench),
    )) {
      const marker = markers.get(root.bench);
      rows.push({
        id,
        k: Number(root.bench.split("-").pop()),
        cpu: traces.get(root.trace).reduce((a, e) => a + e.cpu, 0) + loose,
        app: root.cpu,
        wall: root.wall,
        count: marker?.count,
        isolate: marker?.isolate,
        client: s.client[Number(root.bench.split("-").pop())]?.[0],
      });
    }
  }
  return { run, rows };
}

const [before, after] = files.map(read);
const out = {};
for (const id of Object.keys(before.run.scenarios)) {
  const side = ({ rows, run }) => {
    const mine = rows.filter((r) => r.id === id);
    const warm = mine.filter((r) => r.count > 5);
    return {
      cpu: dist(mine.map((r) => r.cpu)),
      app: dist(mine.map((r) => r.app)),
      warm: dist(warm.map((r) => r.cpu)),
      first: dist(mine.filter((r) => r.count === 1).map((r) => r.cpu)),
      wall: dist(mine.map((r) => r.wall)),
      client: dist(run.scenarios[id].client.map((c) => c[0])),
      isolates: new Set(mine.map((r) => r.isolate)).size,
      seen: run.scenarios[id].seen,
      bytes: run.scenarios[id].bytes,
    };
  };
  out[id] = { before: side(before), after: side(after) };
}
const f = (x) => (x == null ? "–" : x < 10 ? x.toFixed(1) : x.toFixed(0));
const show = (d) => `${f(d.min)}/${f(d.p50)}/${f(d.mean)}`;
const cells = (label, get) => {
  console.log(`\n${label}`);
  for (const [id, { before: a, after: b }] of Object.entries(out)) {
    const [x, y] = [get(a), get(b)];
    const change = x.p50 ? `${((y.p50 / x.p50 - 1) * 100).toFixed(0)}%` : "";
    console.log(
      id.padEnd(16),
      `n ${x.n}/${y.n}`.padEnd(9),
      show(x).padStart(16),
      show(y).padStart(16),
      change.padStart(7),
    );
  }
};
cells("CPU ms per request, min/median/mean, before and after", (s) => s.cpu);
cells("... in isolates that have answered more than five requests", (s) => s.warm);
cells("... of the first request of an isolate", (s) => s.first);
cells("Wall ms inside the Worker", (s) => s.wall);
cells("Time to first byte at the client, network included", (s) => s.client);
if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
