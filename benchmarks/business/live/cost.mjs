#!/usr/bin/env node
// Price of a million requests of each scenario on both hosts, from what was measured.
//   node live/cost.mjs results/live.json <Worker run with traces>.json <Next.js run>.json [--json=out.json]
// Overage prices, compared with both price pages on 22 and 23 December 2026:
//   Vercel Pro, iad1: $2.00/M CDN requests, $0.60/M invocations, $0.128 per CPU hour, $0.0106 per GB-hour (2 GB functions),
//                     $0.40/M reads of the data cache (the Runtime Cache price, which new teams pay)
//   Workers Paid:     $0.30/M requests (also for each fetch of a cache-enabled entrypoint), $0.02 per million CPU ms,
//                     R2 class B $0.36/M, Durable Objects $0.15/M. No charge for waiting.
// Left out: plan fees, included amounts, logs, and transfer. Only Vercel charges for transfer: $0.06 per GB between its functions
// and its CDN, and $0.15 per GB to visitors. `origin` is the former at the size without compression, so it is the upper end.
// Vercel charges memory for the time an instance is busy. Requests that overlap share it; here every request has it to itself. The
// mock API runs on Cloudflare, so Vercel's wait for it is replaced by the Worker's, which is near it.
// It is assumed that Cloudflare bills the fetches of the cache-enabled entrypoint and not the RPC calls to the same Worker.
import fs from "node:fs";
const [liveFile, tracedFile, nextFile] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const live = JSON.parse(fs.readFileSync(liveFile, "utf8")),
  traced = JSON.parse(fs.readFileSync(tracedFile, "utf8")),
  next = JSON.parse(fs.readFileSync(nextFile, "utf8"));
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
      (e) => e.scenario === id && f(e) && (e.at ?? e.start) >= s.from && (e.at ?? e.start) <= s.to,
    ).length / s.n;
  // A HIT of the cached entrypoint is billed too, but starts no code: only its fetch span shows it.
  const lookups = per((e) => e.name === "fetch" && e.service === "app-response-store"),
    r2 = per((e) => e.name === "r2_get"),
    durable = per((e) => e.kind === "invocation" && e.entrypoint === "CacheMetadata");
  const records = (next.scenarios[id].probe.records ?? []).filter((r) =>
    new RegExp(`^${id}-\\d+$`).test(r.id ?? ""),
  );
  // Each entry is smaller than 8 KB, so a read is one unit.
  const reads = records.length
    ? records.reduce((n, r) => n + r.calls.filter((c) => c[0] !== "backend").length, 0) /
      records.length
    : 0;
  const cpu = a.cdn ? 0 : (a.process ?? a.cpu.mean),
    wall = a.cdn ? 0 : a.wall.mean - (a.upstream.mean ?? 0) + (b.upstream?.mean ?? 0);
  const vercel = {
    cdn: 2,
    invocation: a.cdn ? 0 : 0.6,
    cpu: (cpu * 0.128) / 3.6,
    memory: (wall * 2 * 0.0106) / 3.6,
    cache: reads * 0.4,
  };
  const workers = {
    requests: 0.3 * (1 + lookups),
    cpu: b.cpu.mean * 0.02,
    r2: r2 * 0.36,
    durable: durable * 0.15,
  };
  const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
  out[id] = {
    vercel: {
      ...vercel,
      total: sum(vercel),
      compute: sum(vercel) - 2,
      origin: a.cdn ? 0 : (a.bytes / 1e9) * 1e6 * 0.06,
    },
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
    `transfer to the CDN up to ${v.origin.toFixed(2)}`,
  );
const json = process.argv.find((a) => a.startsWith("--json="))?.slice(7);
if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
