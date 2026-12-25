#!/usr/bin/env node
// What does Cloudflare count toward the 128 MB of an isolate (one running copy of a Worker)? Each
// request adds some MB to live/memory/worker.js, until the isolate is replaced by a new one:
//   text     keeps strings                      buffer   keeps ArrayBuffers
//   dropped  sends an ArrayBuffer as a whole answer and keeps nothing
//   stream   sends as much in chunks of 64 KB and keeps nothing
//
//   node live/memory.mjs [--tag=one] [--n=40] [--rounds=2] [--modes=text,buffer,dropped,stream]
//                        [--keep=8] [--answer=4] [--yes]
//   node live/collect.mjs live/results/memory-<tag>.json          half a minute later
//   node live/memory.mjs report [--tag=one]
//
// Without --yes it only prints the plan. It replaces the app on vinextEast, so run it last.
// --keep: MB that a request adds. --answer: MB of an answer that is sent; the client reads it.
// 40 answers of 4 MB are 160 MB: enough to pass the limit if what was sent went on counting. When
// the requests are spread over several isolates, each adds more MB, so that an isolate can fill.
import fs from "node:fs";
import path from "node:path";
import { price, reserve } from "./budget.mjs";
import { deployWorker, origin, state } from "./hosts.mjs";

const LOCAL = Boolean(process.env.BENCH_LOCAL);
const TARGET = "vinextEast";
const LIMIT_MB = 128;
const MAX_PLAN = 400;
const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const N = Number(arg("n", 40));
const ROUNDS = Number(arg("rounds", 2));
const MODES = arg("modes", "text,buffer,dropped,stream").split(",");
const KEEP = Number(arg("keep", 8));
const ANSWER = Number(arg("answer", 4));
const keeps = (mode) => mode === "text" || mode === "buffer";
const TAG = arg("tag", "one");
if (!/^[a-z0-9]+$/.test(TAG)) throw new Error("--tag takes small letters and digits");
const file = path.join(import.meta.dirname, "results", `memory-${TAG}.json`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SETTLE = 4;
const LOOK = 8;
const plan = { cloudflare: LOOK + ROUNDS * MODES.length * (SETTLE + N) };

let purse;
let errors = 0;
async function send(mode, mb, id) {
  purse.spend("cloudflare");
  const row = { id: `${TAG}-${id}`, mb };
  const start = performance.now();
  try {
    const res = await fetch(`${origin(TARGET)}/${state.backendKey}/${mode}/${mb}`, {
      redirect: "manual",
      headers: {
        "user-agent": "bizbench/1.0",
        "x-bench-id": row.id,
        "accept-encoding": "identity",
      },
    });
    row.status = res.status;
    let bytes = 0;
    for await (const chunk of res.body) bytes += chunk.length;
    row.sentMb = +(bytes / (1 << 20)).toFixed(2);
    row.run = res.headers.get("x-run");
    row.isolate = res.headers.get("x-isolate");
    row.count = Number(res.headers.get("x-count"));
    row.kept = Number(res.headers.get("x-kept-mb"));
    row.colo = res.headers.get("cf-ray")?.split("-")[1];
    if (res.headers.get("x-vercel-mitigated") ?? res.headers.get("cf-mitigated")) errors = 3;
  } catch (error) {
    row.error = error.cause?.code ?? error.message;
  }
  row.ms = Math.round(performance.now() - start);
  if (row.status === 200 && row.isolate && !row.error && errors < 3) errors = 0;
  else {
    console.log(`  ${id}: ${row.error ?? row.status}`);
    if (++errors >= 3) throw Object.assign(new Error("Three errors in a row: stopping"), { row });
  }
  return row;
}

/** New isolates for each mode: a deployment starts them. Waits until it is the one that answers. */
async function start(run) {
  await deployWorker(path.join(import.meta.dirname, "memory"), {
    name: state.names[TARGET],
    main: "worker.js",
    compatibility_date: "2026-12-17",
    workers_dev: true,
    preview_urls: false,
    // No region: a Worker with one spreads the requests of a connection over some 18 isolates.
    limits: { cpu_ms: 200, subrequests: 1 },
    observability: { enabled: true, head_sampling_rate: 1 },
    vars: { KEY: state.backendKey, RUN: run },
  });
  for (let i = 0; i < SETTLE; i++) {
    await sleep(LOCAL ? 0 : i ? 2500 : 5000);
    const row = await send("ping", 1, `${run}-settle${i}`);
    if (LOCAL || row.run === run) return;
  }
  throw new Error(`The deployment for ${run} did not arrive`);
}

/** Two isolates came and went, and the last six answers are all from a third one. */
function replacedTwice(rows) {
  const last = rows.slice(-6).map((r) => r.isolate);
  const before = new Set(
    rows
      .slice(0, -6)
      .map((r) => r.isolate)
      .filter(Boolean),
  );
  before.delete(last[0]);
  return last.length === 6 && last[0] && last.every((id) => id === last[0]) && before.size >= 2;
}

async function measure() {
  if (fs.existsSync(file)) throw new Error(`${file} exists: take another --tag`);
  const run = { target: TARGET, tag: TAG, startedAt: new Date().toISOString(), scenarios: {} };
  purse = reserve(plan);
  let isolates = 0;
  try {
    for (let round = 1; round <= ROUNDS; round++)
      for (const mode of MODES) {
        const name = `${mode}${round}`;
        if (isolates > 3 && !keeps(mode)) {
          console.log(`${name.padEnd(9)} left out: no isolate would get enough requests`);
          continue;
        }
        await start(name);
        if (!isolates) {
          const seen = new Set();
          for (let i = 0; i < LOOK; i++) seen.add((await send("ping", 1, `look-${i}`)).isolate);
          isolates = run.isolates = seen.size;
          console.log(`${LOOK} requests went to ${isolates} isolate${isolates > 1 ? "s" : ""}`);
        }
        const mb = keeps(mode) ? KEEP * Math.min(isolates, 6) : ANSWER * isolates;
        const s = (run.scenarios[name] = {
          mode,
          round,
          mb,
          from: Date.now(),
          to: 0,
          n: 0,
          rows: [],
        });
        for (let i = 0; i < N; i++) {
          try {
            s.rows.push(await send(mode, mb, `${name}-${i}`));
          } catch (error) {
            if (error.row) s.rows.push(error.row);
            throw error;
          } finally {
            s.n = s.rows.length;
            s.to = Date.now();
          }
          if (isolates === 1 && replacedTwice(s.rows)) break;
        }
        console.log(`${name.padEnd(9)} ${mb} MB a request  ${letters(s.rows).text}`);
        const old = s.rows.filter((r) => r.run && r.run !== name).length;
        if (old && !LOCAL) console.log(`  ${old} answers came from an older deployment`);
      }
  } finally {
    fs.writeFileSync(file, JSON.stringify(run));
    purse.close();
  }
  console.log("\nIn half a minute:");
  console.log(`  node live/collect.mjs live/results/${path.basename(file)}`);
  console.log(`  node live/memory.mjs report --tag=${TAG}`);
}

/** One letter for each isolate, in the order of the requests; "!" is an isolate nobody knows. */
function letters(rows) {
  const names = new Map();
  const text = rows.map(({ isolate }) => {
    if (!isolate) return "!";
    if (!names.has(isolate))
      names.set(isolate, String.fromCodePoint((names.size < 26 ? 65 : 71) + names.size));
    return names.get(isolate);
  });
  return { names, text: text.join("") };
}

function report() {
  const run = JSON.parse(fs.readFileSync(file, "utf8"));
  const log = file.replace(/\.json$/, ".events.jsonl");
  const events = fs.existsSync(log)
    ? fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  if (!events.length) console.log("The logs are missing: run live/collect.mjs first");
  const logged = new Map(
    events.filter((e) => e.kind === "invocation" && e.bench).map((e) => [e.bench, e]),
  );
  const markers = new Map(events.filter((e) => e.kind === "marker").map((e) => [e.bench, e]));
  console.log(
    "Each letter is an isolate (one copy of the Worker), in the order of requests; ! is unknown.",
  );
  for (const [name, { mode, mb, rows }] of Object.entries(run.scenarios)) {
    // The log knows the isolate of a request that got no answer.
    for (const r of rows) {
      r.failed = !r.isolate;
      r.isolate ??= markers.get(r.id)?.isolate;
      r.outcome = logged.get(r.id)?.outcome;
    }
    const { names, text } = letters(rows);
    console.log(`\n${name}, ${mb} MB a request: ${text}`);
    let most = 0;
    let past = 0;
    let wentOn = 0;
    const gone = [];
    const early = [];
    for (const [isolate, letter] of names) {
      const mine = rows.filter((r) => r.isolate === isolate);
      const good = mine.filter((r) => !r.failed);
      const total = keeps(mode) ? Math.max(0, ...good.map((r) => r.kept)) : good.length * mb;
      most = Math.max(most, total);
      if (total >= LIMIT_MB) past++;
      if (total >= LIMIT_MB + mb) wentOn++;
      const after = rows.length - 1 - rows.lastIndexOf(mine.at(-1));
      const bad = mine.map((r) => r.outcome).filter((o) => o && o !== "ok");
      // With many isolates, one that is silent may just not have had its turn again.
      const replaced =
        bad.length > 0 || (after > 0 && after >= (names.size > 4 ? 5 : 2) * names.size);
      // Far below the limit it may have gone for another reason, or was only not asked again.
      if (replaced) (total >= LIMIT_MB * 0.75 || bad.length ? gone : early).push(total);
      if (names.size <= 4 || replaced || total >= LIMIT_MB)
        console.log(
          `  ${letter}: ${good.length} answers, ${total} MB ${keeps(mode) ? "kept" : "sent"} by then,`,
          after ? `then not seen in ${after} more requests` : "still there at the end",
          bad.length ? `(log: ${[...new Set(bad)].join(", ")})` : "",
        );
    }
    const outcomes = {};
    for (const { outcome = "not in the log" } of rows)
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    console.log(`  outcomes in the log: ${JSON.stringify(outcomes)}`);
    if (early.length)
      console.log(
        `  not seen again at ${early.join(", ")} MB: far below the limit, so perhaps for another reason`,
      );
    console.log(
      gone.length
        ? `  => replaced at ${gone.join(", ")} MB; the most in one isolate was ${most} MB`
        : past
          ? `  => ${past} got to ${LIMIT_MB} MB, and ${wentOn} of them went on; the most was ${most} MB`
          : `  => no answer: no isolate reached ${LIMIT_MB} MB, the most was ${most} MB`,
    );
  }
}

if (process.argv[2] === "report") report();
else {
  if (plan.cloudflare > MAX_PLAN)
    throw new Error(`${plan.cloudflare} requests: this script may send ${MAX_PLAN} at most`);
  console.log(
    `${ROUNDS} rounds of ${MODES.join(", ")}: ${N} requests each, and some to see the new`,
    `deployment. At most ${plan.cloudflare} requests to Cloudflare, $${price(plan).toFixed(4)}`,
  );
  if (process.argv.includes("--yes")) await measure();
  else console.log("Add --yes to send them");
}
