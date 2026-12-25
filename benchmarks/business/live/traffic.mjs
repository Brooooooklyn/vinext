#!/usr/bin/env node
// CPU time while traffic grows: sends six pages in turn to two Workers, at 1, 5 and 20 requests a
// second for each Worker. Requests leave on a fixed schedule, whether or not the earlier ones have
// been answered. Both Workers get the same requests in the same minutes. Nothing goes to Vercel.
//
//   node live/traffic.mjs                  prints the plan and the price, sends nothing
//   node live/traffic.mjs --yes            sends it (about 7 minutes)
//     [--rates=1,5,20]                     requests a second for each Worker, rising
//     [--rounds=40,50,150]                 measured rounds per rate: one request for each page
//     [--lead=5,10,30]                     rounds before that, which are sent but not measured
//     [--pause=10] [--out=live/results]    seconds between two rates; folder for the results
//     [--vinextEast=<build>] [--vinext=<build>]
//                                          deploys these builds first, so that all isolates are new
//
// It writes traffic-<target>-<time>.json for each Worker. Half a minute later:
//   node live/collect.mjs <each file>
//   node live/traffic-report.mjs <vinextEast file> <vinext file>
import fs from "node:fs";
import path from "node:path";
import { price, reserve } from "./budget.mjs";
import { deployApp, origin } from "./hosts.mjs";
import { apiCalls } from "./measure.mjs";

const MAX_PLAN = 6000;
const MAX_OPEN = 60;
const LATE_MS = 50;
const TARGETS = ["vinextEast", "vinext"]; // as it is today, and with the open pull requests
// `calls`: requests to the mock API that one request causes. They run on Cloudflare too.
const PAGES = {
  landing: { path: () => "/", calls: 0 },
  "isr-product": { path: () => "/isr/products/42", calls: 0 },
  "product-ssr": { path: (i) => `/products/${100 + i}`, calls: 3 },
  listing: { path: () => "/category/shoes?page=2&sort=price", calls: 1 },
  "admin-table": { path: () => "/admin/orders?rows=500", calls: 0 },
  "api-json": { path: () => "/api/products?limit=50&q=shoe", calls: 0 },
};
// The page isr-product is rendered again when it is older than an hour, with three calls. Requests
// that arrive before that is done can start it again: the first three count as such (apiCalls).
const REFRESH_CALLS = 3 * 3;

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const numbers = (name, fallback) => arg(name, fallback).split(",").map(Number);
const [rates, rounds, leads] = [
  numbers("rates", "1,5,20"),
  numbers("rounds", "40,50,150"),
  numbers("lead", "5,10,30"),
];
const pause = Number(arg("pause", 10));
const whole = (list, least) => list.every((n) => Number.isInteger(n) && n >= least);
if (
  rates.length !== rounds.length ||
  rates.length !== leads.length ||
  !rates.every((r, i) => r > (rates[i - 1] ?? 0)) ||
  !whole(rounds, 1) ||
  !whole(leads, 0) ||
  !(pause >= 0)
)
  throw new Error("--rates must rise, and --rounds and --lead need one whole number for each rate");

const ids = Object.keys(PAGES);
const perRound = ids.reduce((sum, id) => sum + 1 + PAGES[id].calls, 0);
const steps = rates.map((rate, i) => ({
  id: `r${rate}`,
  rate,
  lead: leads[i],
  rounds: rounds[i],
  seconds: ((leads[i] + rounds[i]) * ids.length) / rate,
  counted: (leads[i] + rounds[i]) * perRound * TARGETS.length,
}));
const planned = {
  cloudflare: steps.reduce((sum, s) => sum + s.counted, REFRESH_CALLS * TARGETS.length),
};
const seconds = steps.reduce((sum, s) => sum + s.seconds, pause * (steps.length - 1));

console.log(`Pages in turn: ${ids.join(", ")}`);
for (const s of steps)
  console.log(
    `${s.rate}/s to each Worker`.padEnd(22),
    `${s.lead} + ${s.rounds} rounds, ${Math.round(s.seconds)} s, ${s.rounds} measured answers per page and Worker,`,
    `${s.counted} requests with the calls to the API`,
  );
console.log(
  `${planned.cloudflare} requests to Cloudflare, none to Vercel, at most $${price(planned).toFixed(2)}, ${(seconds / 60).toFixed(1)} minutes`,
);
if (planned.cloudflare > MAX_PLAN) throw new Error(`More than ${MAX_PLAN} requests`);
if (!process.argv.includes("--yes")) {
  console.log("Nothing was sent. Add --yes to send it.");
  process.exit();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The same shuffled order for both Workers and in every run. With a fixed order, two isolates that
// take turns would each see only half of the pages.
let seed = 1;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const purse = reserve(planned);
let stop = ""; // why
process.on("SIGINT", () => (stop ||= "interrupted"));
const inARow = {}; // errors, for each Worker and also for each of its pages
const refresh = Object.fromEntries(TARGETS.map((target) => [target, apiCalls(target)]));
const open = new Set();

async function send(target, page, number, bench, answers) {
  const { path: url, calls } = PAGES[page];
  purse.spend("cloudflare", 1 + (page === "isr-product" ? refresh[target](page, url()) : calls));
  const at = Date.now();
  const start = performance.now();
  const since = () => +(performance.now() - start).toFixed(1);
  const answer = { at, status: 0 };
  try {
    const res = await fetch(origin(target) + url(number), {
      redirect: "manual",
      headers: { "user-agent": "bizbench/1.0", "x-bench-id": bench },
      signal: AbortSignal.timeout(30_000),
    });
    answer.headers = since();
    answer.status = res.status;
    if (res.headers.get("x-vercel-mitigated")) stop ||= "a host asks whether this is a bot";
    answer.cache = res.headers.get("x-vinext-cache") ?? undefined;
    answer.place = res.headers.get("cf-placement") ?? undefined;
    answer.bytes = (await res.arrayBuffer()).byteLength;
    answer.total = since();
  } catch (error) {
    // Only the code: the message can hold the address of the app.
    answer.error = String(error.cause?.code ?? error.name);
  }
  answers[bench] = answer;
  const good = answer.status === 200 && !answer.error;
  for (const key of [target, `${target} ${page}`]) {
    inARow[key] = good ? 0 : (inARow[key] ?? 0) + 1;
    if (inARow[key] >= 3)
      stop ||= `three errors in a row from ${key}, last ${answer.error ?? answer.status} at ${page}`;
  }
}

const startedAt = new Date().toISOString();
const runs = Object.fromEntries(
  TARGETS.map((target) => [target, { target, startedAt, pages: ids, scenarios: {} }]),
);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
let number = 0; // of the round, over all rates: every round has a product of its own

async function atRate({ id, rate, lead, rounds: measured }) {
  const from = Date.now();
  const gap = 1000 / rate;
  const plan = [];
  for (let round = 0; round < lead + measured; round++, number++)
    for (const page of shuffled(ids)) {
      const at = (plan.length / TARGETS.length) * gap;
      const bench = `${id}-${page}-${round < lead ? `w${round}` : round - lead}`;
      // One Worker gets each request half a step later: they don't compete here. They take turns at
      // going first, because the mock API keeps an answer once it has made it.
      (round % 2 ? TARGETS.toReversed() : TARGETS).forEach((target, i) =>
        plan.push({ target, page, bench, number, at: at + (i * gap) / TARGETS.length }),
      );
    }
  const own = Object.fromEntries(
    TARGETS.map((target) => [target, { answers: {}, late: 0, skipped: 0, latest: 0, open: 0 }]),
  );
  const start = performance.now();
  for (const next of plan) {
    const wait = start + next.at - performance.now();
    if (wait > 0) await sleep(wait);
    if (stop) break;
    const mine = own[next.target];
    if (open.size >= MAX_OPEN) {
      mine.skipped++;
      continue;
    }
    const late = performance.now() - start - next.at;
    if (late > LATE_MS) mine.late++;
    mine.latest = Math.max(mine.latest, late);
    const sent = send(next.target, next.page, next.number, next.bench, mine.answers)
      .catch((error) => (stop ||= error.message))
      .finally(() => open.delete(sent));
    open.add(sent);
    mine.open = Math.max(mine.open, open.size);
  }
  await Promise.all(open);
  const to = Date.now();
  for (const target of TARGETS) {
    const { answers, late, skipped, latest, open: mostOpen } = own[target];
    const list = Object.values(answers);
    const seen = {};
    for (const a of list) {
      const key = `${a.error ?? a.status} ${a.cache ?? ""}`.trim();
      seen[key] = (seen[key] ?? 0) + 1;
    }
    runs[target].scenarios[id] = {
      from,
      measuredFrom: from + ((lead * ids.length) / rate) * 1000,
      to,
      rate,
      n: Object.keys(answers).filter((bench) => /-\d+$/.test(bench)).length,
      seen,
      late,
      skipped,
      latestMs: +latest.toFixed(1),
      mostOpen,
      answers,
    };
    console.log(
      `${rate}/s`.padEnd(6),
      target.padEnd(11),
      `${list.length} sent, ${late} late (at most ${latest.toFixed(0)} ms), ${skipped} skipped,`,
      `at most ${mostOpen} open, median ${median(list.map((a) => a.headers ?? 0))} ms to the first byte`,
      JSON.stringify(seen),
    );
  }
}

const folder = path.resolve(arg("out", path.join(import.meta.dirname, "results")));
try {
  const builds = TARGETS.filter((target) => arg(target));
  await Promise.all(builds.map((target) => deployApp(path.resolve(arg(target)), target)));
  if (builds.length) {
    console.log(`deployed ${builds.join(" and ")}`);
    await sleep(10_000);
  }
  for (const [i, step] of steps.entries()) {
    if (i && !stop) await sleep(pause * 1000);
    if (stop) break;
    await atRate(step);
  }
} finally {
  purse.close();
  fs.mkdirSync(folder, { recursive: true });
  for (const target of TARGETS) {
    if (!Object.keys(runs[target].scenarios).length) continue;
    if (stop) runs[target].stopped = stop;
    const file = path.join(folder, `traffic-${target}-${startedAt.replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(file, JSON.stringify(runs[target]));
    console.log(file);
  }
}
if (stop) {
  console.log(`STOPPED: ${stop}`);
  process.exitCode = 1;
}
