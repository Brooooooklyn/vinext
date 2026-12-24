#!/usr/bin/env node
// Makes the projects that are deployed: targets/live-next and targets/live-vinext, copies of the local
// targets with the probes of live/probes added. Names and addresses are in live/state.json.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const LIVE = import.meta.dirname;
const ROOT = path.resolve(LIVE, "..");
const T = path.join(ROOT, "targets");
const stateFile = path.join(LIVE, "state.json");

if (!fs.existsSync(stateFile)) {
  // Hard to guess, so that only this benchmark uses the deployments.
  const id = randomBytes(3).toString("hex");
  const names = {
    api: `bizbench-api-${id}`,
    next: `bizbench-next-${id}`,
    vinext: `bizbench-vinext-${id}`,
    vinextEast: `bizbench-vinext-east-${id}`,
  };
  fs.writeFileSync(
    stateFile,
    `${JSON.stringify({ id, names, backendKey: randomBytes(12).toString("hex") }, null, 2)}\n`,
  );
}

for (const [from, to] of [
  ["next", "live-next"],
  ["vinext", "live-vinext"],
]) {
  const target = path.join(T, to);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target);
  for (const name of fs.readdirSync(path.join(T, from))) {
    if (
      [".next", ".cloudflare", ".vinext", ".vercel", "dist", "cache", "node_modules"].includes(name)
    )
      continue;
    fs.cpSync(path.join(T, from, name), path.join(target, name), { recursive: true });
  }
  execFileSync("cp", [
    "-al",
    path.join(T, from, "node_modules"),
    path.join(target, "node_modules"),
  ]);
  fs.cpSync(path.join(LIVE, "probes/app"), path.join(target, "app"), { recursive: true });
  fs.cpSync(path.join(LIVE, "probes/pages"), path.join(target, "pages"), { recursive: true });
  fs.copyFileSync(path.join(LIVE, "probes/probe.ts"), path.join(target, "lib/probe.ts"));
}
fs.copyFileSync(
  path.join(LIVE, "probes/instrumentation.ts"),
  path.join(T, "live-next/instrumentation.ts"),
);
for (const name of ["cloudflare.config.ts", "vite.config.ts"])
  fs.copyFileSync(path.join(LIVE, name), path.join(T, "live-vinext", name));
console.log(fs.readFileSync(stateFile, "utf8").replace(/("backendKey": ").*"/, '$1…"'));
