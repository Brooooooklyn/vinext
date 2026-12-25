#!/usr/bin/env node
// The comparison for a release, in one command: puts Next.js on Vercel and vinext on Workers, sends both
// the same requests in turn, downloads the logs, prints the report, and deletes the deployments again.
//
//   node live/run.mjs --vinext=<build>            prints the plan and the price, sends nothing
//   node live/run.mjs --vinext=<build> --yes      does it (about a quarter of an hour)
//
//   --online           the apps are online already (live/hosts.mjs up)
//   --deploy="..."     puts the vinext app online with this shell command instead of live/hosts.mjs
//   --keep             leaves everything online; otherwise all of this benchmark is deleted at the end
//   --before=<file>    the summary of an earlier release, to show what changed
//   --also=vinextEast  measures the second vinext app in the same run, for example with other settings.
//                      It needs --online, and gets a report of its own
//   --scenarios=a,b    only these; --n=5 and --warm=2 send fewer requests, for a trial
//   --out=<folder>     for the results; live/results otherwise
//
// <build> is a folder with bundle/, assets/ and wrangler.json; the cache Worker is in ../response-store.
// The end is the same after an error or Ctrl+C: requests stop, and the deployments are deleted.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { reserve } from "./budget.mjs";
import * as hosts from "./hosts.mjs";
import {
  agreed,
  arg,
  block,
  chosen,
  hostOf,
  measure,
  RESULTS,
  saveRun,
  sum,
  UPSTREAM,
} from "./measure.mjs";

const LIVE = import.meta.dirname;
const LOCAL = Boolean(process.env.BENCH_LOCAL);
const ALSO = arg("also");
if (ALSO !== undefined && ALSO !== "vinextEast") throw new Error("--also=vinextEast");
const VINEXT = ["vinext", ...(ALSO ? [ALSO] : [])];
const TARGETS = ["next", ...VINEXT];
/** The most that one release may send, everything included. */
const CAP = { vercel: 1150, cloudflare: ALSO ? 4700 : 2600 };
const flag = (name) => process.argv.includes(`--${name}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Requests per page. Each call to the mock API counts on Cloudflare, for both hosts, so pages with many
 * calls get fewer. CPU times often vary twice as much on Workers as on Vercel: vinext gets more. Pages
 * from Vercel's CDN start no function, so a few requests show the first byte.
 */
function size(target, id) {
  const calls = UPSTREAM[id] ?? 0;
  const usual =
    target !== "next"
      ? { n: calls > 2 ? 28 : 36, warm: 6 }
      : ["landing", "isr-product"].includes(id)
        ? { n: 20, warm: 2 }
        : { n: calls > 2 ? 16 : calls ? 30 : 40, warm: 10 };
  return {
    n: Math.min(usual.n, Number(arg("n", usual.n))),
    warm: Math.min(usual.warm, Number(arg("warm", usual.warm))),
  };
}
const TRIES = 10;
// Answers with JSON once the app is online and reaches the mock API, which it calls once.
const READY = { path: "/api/probe?ping=1", calls: 1 };

const { hide } = hosts;
const list = ({ workers, buckets, project }) =>
  hide([...workers, ...buckets, ...(project ? [`${project} (Vercel)`] : [])].join(", ")) ||
  "nothing";

const deploying = [];
let stopCommand = () => {};
/** Runs a shell command that puts the app online. It finds the Wrangler settings in $BENCH_CONFIG. */
export async function deployWith(command, folder) {
  const file = path.join(folder, `.wrangler-run-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(hosts.appConfig(folder, "vinext"), null, 2));
  try {
    await new Promise((resolve, reject) => {
      // A process group of its own, so that everything the command started can be stopped with it.
      const child = spawn("sh", ["-c", command], {
        cwd: folder,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
        env: { ...process.env, BENCH_CONFIG: file },
      });
      for (const output of [child.stdout, child.stderr])
        createInterface({ input: output }).on("line", (line) => console.log(hide(line)));
      stopCommand = () => process.kill(-child.pid, "SIGTERM");
      const timer = setTimeout(() => stopCommand(), 600_000);
      child.on("error", reject);
      child.on("exit", (code, signal) => {
        clearTimeout(timer);
        stopCommand = () => {};
        if (code === 0) resolve();
        else reject(new Error(`The --deploy command ended with ${code ?? signal}`));
      });
    });
  } finally {
    fs.rmSync(file, { force: true });
  }
}
async function putOnline(folder) {
  // Wrangler uploads new static files with a token that Cloudflare gives it for the upload. A proxy
  // that puts the account's token into every request breaks that, so a new build needs --deploy there:
  // a command that uploads from a place with a token of its own.
  const command = arg("deploy");
  const app = () =>
    command && !LOCAL ? deployWith(command, folder) : hosts.deployApp(folder, "vinext");
  deploying.push(
    hosts
      .deployApi()
      .then(() => hosts.deployStore(path.join(folder, "../response-store"), "vinext"))
      .then(app),
    hosts.deployNext(),
  );
  await Promise.all(deploying); // the first failure ends it; cleanUp() waits for the others
  deploying.length = 0;
}

/** Deletes what is online, and what a deployment still under way adds. Returns whether all is gone. */
export async function cleanUp(remove, underWay, wait = 5000) {
  for (let i = 0; i < 4; i++) {
    const late = underWay.splice(0);
    let gone = false;
    try {
      const { deleted, left, clean } = await remove();
      console.log(`Deleted: ${list(deleted)}. Still online: ${list(left)}.`);
      gone = clean;
    } catch (error) {
      console.log(`Deleting failed: ${hide(error.message)}`);
    }
    if (gone && !late.length) return true;
    if (late.length) console.log("Waiting for a deployment that was still under way");
    await Promise.allSettled(late);
    if (!gone) await sleep(wait);
  }
  return false;
}

async function waitUntilReady(purse, target) {
  for (let i = 0; i < TRIES; i++) {
    // Not send(): errors are expected here, and don't count as three in a row.
    purse.spend(hostOf(target));
    purse.spend("cloudflare", READY.calls);
    try {
      const res = await fetch(hosts.origin(target) + READY.path, {
        redirect: "manual",
        headers: { "user-agent": "bizbench/1.0", "x-bench-id": `ready-${target}-${i}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.headers.get("x-vercel-mitigated"))
        throw new Error(`Challenged by ${target}: stopping`);
      if (res.status === 200 && (await res.json()).backend?.ms?.length === 1) return;
    } catch (error) {
      if (/^Challenged|reserve/.test(error.message)) throw error;
    }
    await sleep(LOCAL ? 100 : 6000);
  }
  throw new Error(`${target} does not answer after ${TRIES} tries`);
}

const node = (script, ...args) =>
  promisify(execFile)(process.execPath, [path.join(LIVE, script), ...args], { maxBuffer: 1e8 });
/** Downloads the logs, those of the lead-in requests too, and again if many are late. */
async function collect(file) {
  const run = JSON.parse(fs.readFileSync(file, "utf8"));
  const wider = file.replace(/\.json$/, ".lead-in.json");
  const scenarios = Object.entries(run.scenarios).map(([id, s]) => [
    id,
    { ...s, from: s.leadFrom },
  ]);
  const planned = scenarios.reduce((a, [, s]) => a + s.n + s.warm, 0);
  fs.writeFileSync(wider, JSON.stringify({ ...run, scenarios: Object.fromEntries(scenarios) }));
  try {
    for (let i = 1; ; i++) {
      await sleep(30_000);
      try {
        await node("collect.mjs", wider);
      } catch (error) {
        console.log(`The logs did not come: ${hide(error.stderr || error.message).slice(-300)}`);
        if (i === 3) return;
        continue;
      }
      const events = fs.readFileSync(wider.replace(/\.json$/, ".events.jsonl"), "utf8");
      fs.writeFileSync(file.replace(/\.json$/, ".events.jsonl"), events);
      const found = new Set(
        events
          .split("\n")
          .filter((l) => l.includes('"entrypoint":"default"'))
          .map((l) => JSON.parse(l).bench)
          .filter((bench) => /-w?\d+$/.test(bench ?? "")),
      ).size;
      console.log(`Logs of ${found} of ${planned} requests`);
      if (found >= planned * 0.97 || i === 3) return;
    }
  } finally {
    for (const f of [wider, wider.replace(/\.json$/, ".events.jsonl")])
      fs.rmSync(f, { force: true });
  }
}

if (import.meta.main)
  await main().catch((error) => {
    process.exitCode = 1;
    console.log(hide(error.message));
  });
async function main() {
  const build = arg("vinext") && path.resolve(arg("vinext"));
  const blocks = [];
  for (const [i, id] of chosen().entries()) {
    const group = TARGETS.map((target) => block(target, id, size(target, id)));
    const first = i % group.length; // they take turns at going first
    if (group.every(Boolean)) blocks.push([...group.slice(first), ...group.slice(0, first)]);
    else console.log(`${id}: left out, nothing was recorded for it (live/capture.mjs)`);
  }
  // Checks whether the apps answer, at most TRIES times each.
  const ready = {
    vercel: TRIES,
    cloudflare: TRIES * (VINEXT.length + TARGETS.length * READY.calls),
  };
  const plan = sum([ready, ...blocks.flat().map((b) => b.plan)]);
  const count = (target, part) =>
    blocks.flat().reduce((a, b) => a + (b.target === target ? b[part].length : 0), 0);
  for (const target of TARGETS)
    console.log(
      `${target.padEnd(10)} ${blocks.length} scenarios, ${count(target, "measured")} measured requests, ` +
        `${count(target, "lead")} before them${target === "next" ? `, ${2 * blocks.length} for the server's records` : ""}`,
    );
  console.log(`Checks whether the apps are online: at most ${TRIES} requests each`);
  console.log(
    flag("keep")
      ? "At the end everything stays online (--keep)"
      : "At the end everything of this benchmark is deleted on both hosts, vinextEast included",
  );
  for (const host of Object.keys(CAP))
    if (plan[host] > CAP[host])
      throw new Error(`${plan[host]} requests to ${host} are over the cap of ${CAP[host]}`);
  if (!agreed(plan)) return;
  if (!flag("online")) {
    if (ALSO) throw new Error("--also needs --online");
    if (!build || !fs.existsSync(path.join(build, "wrangler.json")))
      throw new Error("--vinext=<folder of a finished build>, or --online");
    // It would be deleted at the end, though somebody else may still use it.
    const already = LOCAL ? null : hosts.ours(await hosts.online());
    if (already && list(already) !== "nothing")
      throw new Error(`Already online: ${list(already)}. Use --online, or live/hosts.mjs down`);
  }

  let stop;
  let ending = false;
  const stopped = new Promise((_, reject) => (stop = reject));
  stopped.catch(() => {});
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => {
      if (ending) console.log("Please wait: the deployments are being deleted");
      else stop(new Error(`Stopped by ${signal}`));
    });
  // Whatever happens, the deployments are deleted: live/hosts.mjs would end the script at once.
  process.removeAllListeners("uncaughtException").on("uncaughtException", (error) => {
    console.log(hide(error.message));
    stop(error);
  });

  const purse = reserve(plan);
  const startedAt = new Date().toISOString();
  const run = (target) => ({ target, startedAt, scenarios: {}, skipped: {} });
  const runs = Object.fromEntries(TARGETS.map((target) => [target, run(target)]));
  const compare = async () => {
    if (!flag("online")) {
      console.log("Putting the apps online; Vercel builds for a minute or two");
      await putOnline(build);
    }
    await Promise.all(TARGETS.map((target) => waitUntilReady(purse, target)));
    // All apps get a scenario one after the other.
    for (const b of blocks.flat()) {
      const { skipped, ...result } = await measure(purse, b);
      if (skipped) {
        runs[b.target].skipped[b.id] = skipped;
        console.log(b.target.padEnd(10), b.id.padEnd(16), "left out:", skipped);
      } else runs[b.target].scenarios[b.id] = result;
      saveRun(RESULTS, runs[b.target]);
    }
    purse.close();
    const next = saveRun(RESULTS, runs.next);
    const time = startedAt.replace(/[:.]/g, "-");
    for (const target of VINEXT) {
      const file = saveRun(RESULTS, runs[target]);
      if (LOCAL) console.log("BENCH_LOCAL is set: there are no logs to download");
      else await collect(file);
      const summary = path.join(
        RESULTS,
        `release-${target === ALSO ? `${ALSO}-` : ""}${time}.json`,
      );
      const before =
        arg("before") && target !== ALSO ? [`--before=${path.resolve(arg("before"))}`] : [];
      const args = [next, file, `--json=${summary}`, ...before];
      const { stdout } = await node("release-report.mjs", ...args);
      console.log(`\n${target}\n${stdout}`);
    }
  };
  try {
    await Promise.race([compare(), stopped]);
  } catch (error) {
    process.exitCode = 1;
    console.log(hide(error.message));
    if (Object.keys(runs.vinext.scenarios).length)
      console.log(`What was measured until then is in ${RESULTS}, without the logs`);
  } finally {
    ending = true;
    try {
      purse.close(); // no request leaves after this, also when the comparison was stopped half-way
      stopCommand();
    } catch (error) {
      console.log(hide(error.message)); // nothing may keep the deployments from being deleted
    }
    if (flag("keep"))
      console.log(LOCAL ? "Kept" : `Online: ${list(hosts.ours(await hosts.online()))}`);
    else if (LOCAL) console.log("BENCH_LOCAL is set: nothing to delete");
    else if (!(await cleanUp(hosts.down, deploying))) {
      process.exitCode = 1;
      console.log("SOMETHING MAY STILL BE ONLINE. Run: node live/hosts.mjs down");
    }
  }
  process.exit();
}
