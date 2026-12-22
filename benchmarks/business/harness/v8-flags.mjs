#!/usr/bin/env node
// Experiment: the workerd config of the vinext target with V8 flags added, as a target of its own.
//
//   node harness/v8-flags.mjs <directory> --max-semi-space-size=32 [more flags]
//   BIZBENCH_TARGETS_DIR=<directory> node harness/bench.mjs --targets=vinext-workerd ...
//
// Run harness/workerd-config.mjs first. V8 flags win over the limits that workerd sets itself. With
// a memory limit, workerd allows V8 a young generation of at most 8 MB (single-tenant-policy.h).
import fs from "node:fs";
import path from "node:path";
import { WORKERD_CONFIG } from "./targets.mjs";
import { addV8Flags } from "./workerd-config.mjs";

const [directory, ...flags] = process.argv.slice(2);
if (!directory || flags.length === 0) {
  console.error("Usage: node harness/v8-flags.mjs <directory> --flag...");
  process.exit(2);
}
const output = path.join(path.resolve(directory), "vinext/.cloudflare/workerd.bin");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, addV8Flags(fs.readFileSync(WORKERD_CONFIG), flags));
console.log(output);
