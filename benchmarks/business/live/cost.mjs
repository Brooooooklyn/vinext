#!/usr/bin/env node
// Price of a million requests of each scenario on both hosts, from what was measured.
//   node live/cost.mjs results/live.json <Worker run with traces>.json [--json=out.json]
// Overage prices, compared with both price pages on 22 December 2026. Plan fees, included amounts and transfer are left out:
//   Vercel Pro, iad1: $2.00/M CDN requests, $0.60/M invocations, $0.128 per CPU hour, $0.0106 per GB-hour (2 GB functions)
//   Workers Paid:     $0.30/M requests (also for each fetch of a cache-enabled entrypoint), $0.02 per million CPU ms,
//                     R2 class B $0.36/M, Durable Objects $0.15/M. No charge for waiting.
// Vercel charges memory for the time an instance is busy: requests that overlap share it, so this is the upper end.
import fs from "node:fs";
const [liveFile, tracedFile] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const live = JSON.parse(fs.readFileSync(liveFile, "utf8")),
  traced = JSON.parse(fs.readFileSync(tracedFile, "utf8"));
const events = fs
  .readFileSync(tracedFile.replace(/\.json$/, ".events.jsonl"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const out = {};
for (const [id, { next: a, vinext: b }] of Object.entries(live)) {
  const s = traced.scenarios[id];
  const per = (f) =>
    events.filter(
      (e) =>
        e.scenario === id && f(e) && (e.at ?? e.start) >= s.from && (e.at ?? e.start) <= s.to + 500,
    ).length / s.n;
  const cached = per((e) => e.kind === "invocation" && e.entrypoint === "ResponseStoreBinding"),
    r2 = per((e) => e.name === "r2_get"),
    durable = per((e) => e.kind === "invocation" && e.entrypoint === "CacheMetadata");
  // A HIT of the cached entrypoint is billed too, but starts no code: every page lookup makes one fetch.
  const lookups = Math.max(cached, b.lookup?.p50 > 0 ? 1 : 0);
  const cpu = a.cdn ? 0 : (a.process ?? a.cpu.mean),
    wall = a.cdn ? 0 : a.wall.mean - (a.upstream.mean ?? 0) + 25; // 25 ms: the mock API as seen from the same region
  const vercel = {
    cdn: 2,
    invocation: a.cdn ? 0 : 0.6,
    cpu: (cpu * 0.128) / 3.6,
    memory: (wall * 2 * 0.0106) / 3.6,
  };
  if (!a.cdn && !(a.upstream.p50 > 0)) vercel.memory = (a.wall.mean * 2 * 0.0106) / 3.6;
  const workers = {
    requests: 0.3 * (1 + lookups),
    cpu: b.cpu.mean * 0.02,
    r2: r2 * 0.36,
    durable: durable * 0.15,
  };
  const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
  out[id] = {
    vercel: { ...vercel, total: sum(vercel), compute: sum(vercel) - 2 },
    workers: { ...workers, total: sum(workers) },
  };
}
const f = (v) => v.toFixed(2).padStart(7);
console.log(
  "$ per million requests".padEnd(24),
  "Vercel total | without its CDN request fee | Workers total (requests, CPU, R2, DO)",
);
for (const [id, { vercel: v, workers: w }] of Object.entries(out))
  console.log(
    id.padEnd(24),
    f(v.total),
    f(v.compute),
    f(w.total),
    `(${[w.requests, w.cpu, w.r2, w.durable].map((x) => x.toFixed(2)).join(", ")})`,
    `${(v.total / w.total).toFixed(1)}x`,
    `${(v.compute / w.total).toFixed(1)}x`,
  );
const json = process.argv.find((a) => a.startsWith("--json="))?.slice(7);
if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
