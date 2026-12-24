#!/usr/bin/env node
// CPU time of the 1st, 2nd, ... request of a fresh server, one at a time.
//   node harness/warmcurve.mjs [--n=200] [--runs=5] [--scenarios=product-ssr,api-json] [--targets=vinext-workerd,next-node]
// Hosted, a platform spreads requests over many isolates or processes: this shows what a request costs in one
// that has not yet optimised its code. Appends to results/warmcurve.jsonl.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { NODE_BIN, startTarget } from "./targets.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { cpuMs, median, sleep } from "./lib.mjs";

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const N = Number(arg("n", 200)),
  RUNS = Number(arg("runs", 5)),
  PORT = 8500;
const targets = arg("targets", "vinext-workerd,next-node").split(","),
  ids = arg("scenarios", "product-ssr,api-json").split(",");
const root = path.join(import.meta.dirname, "..");
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const get = (p) =>
  new Promise((ok, no) =>
    http
      .get({ host: "127.0.0.1", port: PORT, path: p, agent }, (r) => {
        r.resume();
        r.on("end", () => ok(r.statusCode));
      })
      .on("error", no),
  );
const backend = spawn("taskset", ["-c", "3", NODE_BIN, path.join(root, "backend/server.mjs")], {
  stdio: "ignore",
  env: { ...process.env, PORT: "9100", NODE_ENV: "production" },
});
await sleep(700);
const curves = {};
try {
  for (let run = 0; run < RUNS; run++)
    for (const id of ids)
      for (const target of targets) {
        const s = SCENARIOS.find((x) => x.id === id);
        const server = await startTarget(target, { port: PORT, cpu: 1 });
        try {
          await sleep(400);
          const cpu = [];
          for (let k = 0; k < N; k++) {
            const before = cpuMs(server.pid);
            const status = await get(
              s.regex ? s.path.replace(/\[.*$/, "") + (1 + ((run * N + k) % 990)) : s.path,
            );
            if (status !== 200) throw new Error(`${target} ${id}: ${status}`);
            await sleep(3); // let the server finish what it does after the response
            cpu.push(cpuMs(server.pid) - before);
          }
          (curves[`${id} ${target}`] ??= []).push(cpu);
          fs.appendFileSync(
            path.join(root, "results/warmcurve.jsonl"),
            JSON.stringify({ id, target, run, cpu: cpu.map((x) => +x.toFixed(3)) }) + "\n",
          );
        } finally {
          await server.stop();
        }
      }
} finally {
  backend.kill();
  agent.destroy();
}
const bands = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 5],
  [5, 10],
  [10, 20],
  [20, 50],
  [50, 100],
  [100, 200],
  [200, 400],
].filter(([a]) => a < N);
console.log(
  "".padEnd(30),
  bands.map(([a, b]) => (b - a === 1 ? `#${b}` : `${a + 1}-${b}`).padStart(8)).join(""),
);
for (const [k, runs] of Object.entries(curves))
  console.log(
    k.padEnd(30),
    bands
      .map(([a, b]) =>
        median(runs.flatMap((r) => r.slice(a, b)))
          .toFixed(1)
          .padStart(8),
      )
      .join(""),
  );
