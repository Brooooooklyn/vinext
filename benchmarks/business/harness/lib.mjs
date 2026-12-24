import { readFileSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { cpus } from "node:os";

const TICK_MS = 10; // getconf CLK_TCK = 100

/** pid plus all descendants. */
export function tree(pid) {
  const kids = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const s = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1]);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push(Number(d));
    } catch {}
  }
  const out = [];
  const walk = (p) => {
    out.push(p);
    for (const k of kids.get(p) ?? []) walk(k);
  };
  walk(pid);
  return out;
}

/** user+system CPU ms used by the process tree, all threads. */
export function cpuMs(pid) {
  let t = 0;
  for (const p of tree(pid)) {
    try {
      // schedstat has ns resolution; sum over threads. Threads that exit are missed, so fall back to stat when larger.
      let ns = 0;
      for (const tid of readdirSync(`/proc/${p}/task`))
        ns += Number(readFileSync(`/proc/${p}/task/${tid}/schedstat`, "utf8").split(" ")[0]);
      const s = readFileSync(`/proc/${p}/stat`, "utf8");
      const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
      t += Math.max(ns / 1e6, (Number(f[11]) + Number(f[12])) * TICK_MS);
    } catch {}
  }
  return t;
}

const status = (p, k) =>
  Number(readFileSync(`/proc/${p}/status`, "utf8").match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? 0) /
  1024;
export const rssMb = (pid) =>
  tree(pid).reduce((a, p) => {
    try {
      return a + status(p, "VmRSS");
    } catch {
      return a;
    }
  }, 0);

export function stealPct(prev) {
  const v = readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/).slice(1).map(Number);
  const cur = { steal: v[7], total: v.reduce((a, b) => a + b, 0) };
  return prev ? (100 * (cur.steal - prev.steal)) / Math.max(1, cur.total - prev.total) : cur;
}

export function run(cmd, args, { cpu, env, input } = {}) {
  return new Promise((resolve, reject) => {
    const p =
      cpu == null
        ? spawn(cmd, args, { env: { ...process.env, ...env } })
        : spawn("taskset", ["-c", String(cpu), cmd, ...args], { env: { ...process.env, ...env } });
    let out = "",
      err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    if (input) p.stdin.end(input);
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(0, 2000)}`)),
    );
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const machine = () => ({ cpu: cpus()[0].model, cores: cpus().length });
