#!/usr/bin/env node
// Compares builds: every round measures all variants of a scenario one after the other, in another
// order each time, so drift of the machine does not favour one of them.
//
//   node harness/ab.mjs <variants.json> --out=results/ab.jsonl [--rounds=3] [--first=1] [--scenarios=landing,...]
//
// variants.json is a list of
//   { "id": "patched", "target": "vinext-workerd",
//     "targetsDir": "...", "workerd": "...", "node": "...", "scenarios": ["landing"],
//     "acceptEncoding": "gzip" }
// All but id and target are optional: the normal build, workerd and Node.js, and every scenario.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [file, ...options] = process.argv.slice(2);
const option = (name, fallback) =>
  options.find((o) => o.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = option("out");
if (!file || !out) {
  console.error("Usage: node harness/ab.mjs <variants.json> --out=<file.jsonl> [--rounds=3]");
  process.exit(2);
}
const variants = JSON.parse(fs.readFileSync(file, "utf8"));
const rounds = Number(option("rounds", "3"));
const first = Number(option("first", "1"));
const scenarios = option(
  "scenarios",
  "landing,isr-product,product-ssr,product-cached,listing,admin-table,rsc-nav,api-json,pages-api",
).split(",");

/** A run that was stopped goes on where it ended. */
const key = (r) => [r.round, r.scenario, r.variant].join();
const done = new Set(
  fs.existsSync(out)
    ? fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse).map(key)
    : [],
);

for (let round = first; round < first + rounds; round++) {
  for (const [index, scenario] of scenarios.entries()) {
    const measured = variants.filter((v) => !v.scenarios || v.scenarios.includes(scenario));
    const offset = (round + index) % measured.length;
    const order = [...measured.slice(offset), ...measured.slice(0, offset)];
    // With two builds, turning the order around as well would undo the change of the first one.
    if (round % 2 === 0 && order.length > 2) order.reverse();
    for (const { id, target, targetsDir, workerd, node, acceptEncoding } of order) {
      if (done.has(key({ round, scenario, variant: id }))) continue;
      const args = [`--round=${round}`, `--scenarios=${scenario}`, `--targets=${target}`];
      args.push(`--variant=${id}`, `--out=${path.resolve(out)}`);
      if (node) args.push(`--node=${node}`);
      if (acceptEncoding) args.push(`--accept-encoding=${acceptEncoding}`);
      const env = { ...process.env };
      if (targetsDir) env.BIZBENCH_TARGETS_DIR = targetsDir;
      if (workerd) env.BIZBENCH_WORKERD = workerd;
      process.stdout.write(`${round} ${id.padEnd(16)} `);
      const { status } = spawnSync(
        process.execPath,
        ["--no-warnings", path.join(import.meta.dirname, "bench.mjs"), ...args],
        { env, stdio: "inherit" },
      );
      if (status !== 0) process.exit(status ?? 1);
    }
  }
}
