#!/usr/bin/env node
// Medians over the rounds, per scenario and target, with the spread between rounds.
//   node harness/summarise.mjs [results/local.jsonl] [--json=out.json]
// Suspect cells (server CPU not busy, failed responses) are left out and counted.
import fs from "node:fs";
import path from "node:path";
import { SCENARIOS } from "./scenarios.mjs";
const root = path.join(import.meta.dirname, "..");
const file =
  process.argv.slice(2).find((a) => !a.startsWith("--")) ?? path.join(root, "results/local.jsonl");
const median = (l) => {
  const s = l.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const cells = new Map();
for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(line);
  const key = `${r.variant ? `${r.variant}:` : ""}${r.scenario}`;
  const byTarget = cells.get(key) ?? cells.set(key, {}).get(key);
  (byTarget[r.target] ??= []).push(r);
}
const out = {};
for (const [key, byTarget] of cells) {
  out[key] = {};
  for (const [target, all] of Object.entries(byTarget)) {
    const good = all.filter((r) => !r.error && !r.skipped && !r.suspect);
    const cpu = good.map((r) => r.cpuMsPerReq);
    out[key][target] = {
      rounds: good.length,
      dropped: all
        .filter((r) => !good.includes(r))
        .map((r) => r.suspect ?? r.error?.slice(0, 120) ?? r.skipped),
      cpu: median(cpu),
      spread: cpu.length > 1 ? (Math.max(...cpu) - Math.min(...cpu)) / median(cpu) : null,
      rps: median(good.map((r) => r.sat.rps)),
      soloMs: median(good.map((r) => r.solo?.total?.p50)),
      soloTtfb: median(good.map((r) => r.solo?.ttfb?.p50)),
      soloCpu: median(good.map((r) => r.solo?.cpuMsPerReq)),
      rss: median(good.map((r) => r.rssLoad)),
      bytes: median(good.map((r) => r.sat.bytes)),
      upstream: median(good.map((r) => r.upstreamPerReq)),
      warmed: good.map((r) => r.warm?.length),
    };
  }
}
const T = ["vinext-workerd", "vinext-node", "next-node"];
const f = (v, d = 2) => (v == null ? "-" : v.toFixed(d)).padStart(8);
console.log(
  `${"".padEnd(18)}CPU ms/request: ${T.join(" / ")}  | workerd vs next | alone ms (same order) | upstream | rounds, spread`,
);
for (const id of [
  ...SCENARIOS.map((s) => s.id),
  ...[...cells.keys()].filter((k) => k.includes(":")),
]) {
  const c = out[id];
  if (!c) continue;
  const g = (k) => T.map((t) => c[t]?.[k]);
  const ratio = c[T[0]]?.cpu / c[T[2]]?.cpu;
  console.log(
    `${id.padEnd(18)}${g("cpu")
      .map((v) => f(v))
      .join("")} |${f(ratio)}x |${g("soloMs")
      .map((v) => f(v, 1))
      .join("")} |${g("upstream")
      .map((v) => f(v, 2))
      .join(
        "",
      )} | ${T.map((t) => (c[t] ? `${c[t].rounds}${c[t].spread == null ? "" : ` ±${(50 * c[t].spread).toFixed(0)}%`}${c[t].dropped.length ? ` dropped ${c[t].dropped.length}` : ""}` : "-")).join(", ")}`,
  );
}
const json = process.argv.find((a) => a.startsWith("--json="))?.slice(7);
if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
