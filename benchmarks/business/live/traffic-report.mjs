#!/usr/bin/env node
// What CPU time a page costs at each rate of live/traffic.mjs, from Cloudflare's logs, and how it
// depends on what the isolate has done before. live/collect.mjs has downloaded the logs.
//
//   node live/traffic-report.mjs <traffic-vinextEast-....json> <traffic-vinext-....json>
//        [--next=<file>] [--json=out.json]
//
// --next: a JSON object with the mean CPU ms of Next.js for each page, such as {"listing": 30.7}. Take
// `next.process` of results/live.json, the CPU time of the whole process: the published tables and
// live/release-report.mjs use it too. Then it also prints CPU time relative to Next.js: the geometric
// mean over the pages of that file.
//
// CPU time is the sum of all invocations of a request, the cache Worker's included. Wall time is
// the app's own invocation: with the waits for the cache and the API, without the network to the
// visitor.
// "First" is the first request for its page in an isolate, counted over the whole run. The requests
// of the lead-in count there and in the number of isolates, and nowhere else.
import fs from "node:fs";

const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const option = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
if (files.length !== 2)
  throw new Error("Two results files: the one of today, then the patched one");
const next = option("next") && JSON.parse(fs.readFileSync(option("next"), "utf8"));

const sum = (list) => list.reduce((a, b) => a + b, 0);
const mean = (list) => (list.length ? sum(list) / list.length : null);
function quantile(list, p) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const at = p * (s.length - 1);
  const low = s[Math.floor(at)];
  return low + (s[Math.ceil(at)] - low) * (at % 1);
}
const median = (list) => quantile(list, 0.5);
const BEFORE = { 0: [0, 0], "1-4": [1, 4], "5-19": [5, 19], "20+": [20, Infinity] };

function read(file) {
  const run = JSON.parse(fs.readFileSync(file, "utf8"));
  const events = fs
    .readFileSync(file.replace(/\.json$/, ".events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const invocations = events.filter((e) => e.kind === "invocation");
  const roots = invocations.filter(
    (e) => e.bench && e.service === "app" && e.entrypoint === "default",
  );
  const byTrace = new Map(roots.map((e) => [e.trace, e]));
  const byBench = new Map(roots.map((e) => [e.bench, e]));
  const cpu = new Map(roots.map((e) => [e, 0]));
  // Some invocations of the cache Worker have a trace of their own. The requests that were open
  // when it began share its CPU time; when none was, it goes to the nearest request.
  let looseCpu = 0;
  for (const e of invocations) {
    const own = byTrace.get(e.trace);
    if (own) {
      cpu.set(own, cpu.get(own) + e.cpu);
      continue;
    }
    looseCpu += e.cpu;
    if (!e.cpu || !roots.length) continue;
    let near = roots.filter((r) => e.at >= r.at - 5 && e.at <= r.at + r.wall);
    if (!near.length)
      near = [roots.reduce((a, b) => (Math.abs(b.at - e.at) < Math.abs(a.at - e.at) ? b : a))];
    for (const r of near) cpu.set(r, cpu.get(r) + e.cpu / near.length);
  }

  const split = (bench) => /^(r[\d.]+)-(.+)-(w?)\d+$/.exec(bench) ?? [];
  const markers = events
    .filter((e) => e.kind === "marker" && split(e.bench).length)
    .map(({ bench, isolate, count }) => {
      const [, rate, page, lead] = split(bench);
      return { bench, isolate, count, rate, page, lead: lead === "w" };
    });
  // In each isolate, in order: is it the first request for its page there? Not known when some
  // earlier requests of the isolate have no log line here, and no other one was for that page.
  for (const list of Map.groupBy(markers, (m) => m.isolate).values()) {
    const pages = new Set();
    for (const [i, m] of list.sort((a, b) => a.count - b.count).entries()) {
      m.turn = pages.has(m.page) ? "later" : m.count - 1 > i ? "unknown" : "first";
      pages.add(m.page);
    }
  }
  const markerOf = new Map(markers.map((m) => [m.bench, m]));

  const rates = {};
  for (const [id, s] of Object.entries(run.scenarios)) {
    const answers = Object.entries(s.answers).filter(([bench]) => !split(bench)[3]);
    const good = answers.filter(([, a]) => a.status === 200 && !a.error);
    const rows = good.map(([bench, a]) => {
      const root = byBench.get(bench);
      const marker = markerOf.get(bench);
      return {
        page: split(bench)[2],
        secondHalf: a.at >= (s.measuredFrom + s.to) / 2,
        cpu: root && cpu.get(root),
        wall: root?.wall,
        isolate: marker?.isolate,
        before: marker && marker.count - 1,
        turn: marker?.turn,
      };
    });
    const mine = markers.filter((m) => m.rate === id);
    const isolates = (list) => {
      const n = new Set(list.map((m) => m.isolate)).size;
      return { isolates: n, perIsolate: n ? list.length / n : null };
    };
    rates[id] = {
      rate: s.rate,
      bad: answers.length - good.length,
      late: s.late,
      skipped: s.skipped,
      rows: rows.filter((r) => r.cpu != null),
      answers: good.length,
      noCpuLine: rows.filter((r) => r.cpu == null).length,
      noIsolateLine: rows.filter((r) => r.isolate == null).length,
      noLine: rows.filter((r) => r.cpu == null && r.isolate == null).length,
      ...isolates(mine),
      ofPage: (page) => isolates(mine.filter((m) => m.page === page)),
    };
  }
  return { run, rates, looseShare: looseCpu / (sum(invocations.map((e) => e.cpu)) || 1) };
}

const stats = (rows) => ({
  n: rows.length,
  mean: mean(rows.map((r) => r.cpu)),
  median: median(rows.map((r) => r.cpu)),
  wall: median(rows.map((r) => r.wall)),
});
function firstShare(rows) {
  const known = rows.filter((r) => r.turn === "first" || r.turn === "later");
  return known.length ? known.filter((r) => r.turn === "first").length / known.length : null;
}
const group = {
  all: () => true,
  first: (r) => r.turn === "first",
  later: (r) => r.turn === "later",
};

/** t value of a 95% interval, for a spread that comes from n + 1 independent parts. */
const t95 = (n) =>
  [12.7, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23][n - 1] ?? 1.96 + 2.5 / n;
/**
 * The mean logarithm of the CPU time of some pages, and half of its 95% interval. In real logs an
 * isolate that was slow on one page was slow on all: machines differ. So all answers of an isolate
 * together count as one part. Taken as independent, they give an interval that is far too narrow.
 */
function level(rows, some) {
  const parts = new Map();
  let least = Infinity;
  const logs = some.map((page) => {
    const mine = rows.filter((r) => r.page === page);
    least = Math.min(least, mine.length);
    const middle = mean(mine.map((r) => r.cpu));
    for (const r of mine) {
      const key = r.isolate ?? r;
      const part = (r.cpu / middle - 1) / mine.length / some.length;
      parts.set(key, (parts.get(key) ?? 0) + part);
    }
    return Math.log(middle);
  });
  // One or two answers can't show how far apart they are.
  const n = least < 3 ? 0 : parts.size;
  const spread = sum([...parts.values()].map((x) => x * x)) * (n / (n - 1));
  return { log: mean(logs), half: n > 1 ? t95(n - 1) * Math.sqrt(spread) : Infinity };
}
/**
 * Geometric mean over the pages of (mean CPU of `top`) / (mean CPU of `bottom`), with its 95%
 * interval. Both are rows; `bottom` can also be {page: CPU ms}, which counts as exact.
 */
function relative(top, bottom) {
  const exact = !Array.isArray(bottom);
  const has = (rows, page) => rows.some((r) => r.page === page && r.cpu > 0);
  const some = pages.filter((p) => has(top, p) && (exact ? bottom[p] > 0 : has(bottom, p)));
  if (!some.length) return null;
  const above = level(top, some);
  const below = exact
    ? { log: mean(some.map((p) => Math.log(bottom[p]))), half: 0 }
    : level(bottom, some);
  const [log, half] = [above.log - below.log, Math.hypot(above.half, below.half)];
  const [value, low, high] = [log, log - half, log + half].map(Math.exp);
  return { pages: some.length, value, low, high };
}

const sides = { today: read(files[0]), patched: read(files[1]) };
const pages = sides.today.run.pages;
const out = {};
for (const id of Object.keys(sides.today.rates).filter((r) => sides.patched.rates[r])) {
  out[id] = {};
  for (const [side, { rates }] of Object.entries(sides)) {
    const { rows, ofPage, ...rest } = rates[id];
    out[id][side] = {
      ...rest,
      firstShare: firstShare(rows),
      firstShareSecondHalf: firstShare(rows.filter((r) => r.secondHalf)),
      unknownTurn: rows.filter((r) => r.turn === "unknown").length,
      relativeToNext:
        next &&
        Object.fromEntries(
          Object.entries(group).map(([g, pick]) => [g, relative(rows.filter(pick), next)]),
        ),
      pages: Object.fromEntries(
        pages.map((page) => {
          const mine = rows.filter((r) => r.page === page);
          const parts = Object.entries(group).map(([g, pick]) => [g, stats(mine.filter(pick))]);
          const before = Object.entries(BEFORE).map(([label, [low, high]]) => [
            label,
            stats(mine.filter((r) => r.before >= low && r.before <= high)),
          ]);
          return [
            page,
            {
              ...ofPage(page),
              firstShare: firstShare(mine),
              ...Object.fromEntries(parts),
              before: Object.fromEntries(before),
              relativeToNext: next?.[page] > 0 ? mean(mine.map((r) => r.cpu)) / next[page] : null,
            },
          ];
        }),
      ),
    };
  }
  out[id].patchedToToday = relative(
    ...["patched", "today"].map((side) => sides[side].rates[id].rows),
  );
}

const f = (x) => (x == null || Number.isNaN(x) ? "–" : x < 10 ? x.toFixed(1) : x.toFixed(0));
const percent = (x) => (x == null ? "–" : `${(x * 100).toFixed(0)}%`);
const ratio = (r) => {
  if (!r) return "–";
  const range = r.high < Infinity ? `${r.low.toFixed(2)} to ${r.high.toFixed(2)}` : "too few";
  return `${r.value.toFixed(2)} (${range})`;
};
const pair = (s) => (s.n ? `${f(s.mean)}/${f(s.median)}` : "–");
const table = (rows) => {
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows)
    console.log(
      r
        .map((c, i) => (i < 2 ? String(c).padEnd(width[i]) : String(c).padStart(width[i])))
        .join("  "),
    );
};
const each = (make) =>
  Object.entries(out).flatMap(([, both]) =>
    ["today", "patched"].map((side) => make(`${both[side].rate}/s`, side, both[side])),
  );

console.log("All pages together. today = vinext as it is, patched = with the open pull requests\n");
table([
  [
    "rate",
    "Worker",
    "answers",
    "isolates",
    "requests per isolate",
    "first of page",
    "in the 2nd half",
  ],
  ...each((rate, side, s) => [
    rate,
    side,
    s.answers,
    s.isolates,
    f(s.perIsolate),
    percent(s.firstShare),
    percent(s.firstShareSecondHalf),
  ]),
]);
console.log(
  "(rate: requests a second for each Worker; isolates and requests per isolate: with the lead-in.\n" +
    "The rates ran in this order on the same isolates. A higher rate started with warmer ones, so less\n" +
    "CPU time there can come from that alone. Compare the later requests to see what the rate does.)",
);

if (next) {
  const used = pages.filter((p) => next[p] > 0);
  const unused = pages.filter((p) => !used.includes(p));
  console.log(
    `\nCPU time relative to Next.js: geometric mean over ${used.join(", ")}, with its 95% interval`,
  );
  if (unused.length)
    console.log(`(left out, no CPU time above 0 in the file: ${unused.join(", ")})`);
  const cell = (r) =>
    r && r.pages < used.length ? `${ratio(r)}, only ${r.pages} pages` : ratio(r);
  table([
    ["rate", "Worker", "all", "first of page", "later"],
    ...each((rate, side, { relativeToNext: r }) => [
      rate,
      side,
      ...Object.keys(group).map((g) => cell(r[g])),
    ]),
  ]);
  for (const side of ["today", "patched"]) {
    // The first rate from which on no interval lies above 1.
    const list = Object.values(out).map((both) => both[side]);
    const above = list.findLastIndex((s) => !(s.relativeToNext.all?.low <= 1));
    const from = list[above + 1];
    console.log(
      `${side}: ${from ? `from ${from.rate}/s on no longer clearly above Next.js (the interval reaches 1.00)` : "clearly above Next.js at the highest rate"}`,
    );
  }
  console.log(
    "(Next.js: from an earlier day, one request at a time, a warm process, the same number at every\n" +
      "rate. The intervals hold what vinext's isolates differ by, not what Next.js can differ by.)",
  );
}
console.log("\nCPU time, patched relative to today, over all pages, with its 95% interval:");
for (const both of Object.values(out))
  console.log(`${both.today.rate}/s`.padEnd(6), ratio(both.patchedToToday));

for (const both of Object.values(out)) {
  console.log(`\n${both.today.rate}/s: CPU ms, mean/median, and wall ms, median`);
  const lines = (make) =>
    pages.flatMap((p) =>
      ["today", "patched"].map((side) => [p, side, ...make(both[side].pages[p])]),
    );
  table([
    [
      "page",
      "Worker",
      "answers",
      "isolates",
      "per isolate",
      "first",
      "CPU all",
      "CPU first",
      "CPU later",
      "wall",
    ].concat(next ? "to Next.js" : []),
    ...lines((s) => [
      s.all.n,
      s.isolates,
      f(s.perIsolate),
      percent(s.firstShare),
      pair(s.all),
      pair(s.first),
      pair(s.later),
      f(s.all.wall),
      ...(next ? [s.relativeToNext == null ? "–" : s.relativeToNext.toFixed(2)] : []),
    ]),
  ]);
  console.log(
    "By the number of requests that the isolate had got before, answers: CPU mean/median, wall",
  );
  table([
    ["page", "Worker", ...Object.keys(BEFORE)],
    ...lines((s) =>
      Object.values(s.before).map((b) => (b.n ? `${b.n}: ${pair(b)}, ${f(b.wall)}` : "–")),
    ),
  ]);
}

console.log("\nMissing");
for (const [side, { rates, looseShare, run }] of Object.entries(sides)) {
  for (const [id, r] of Object.entries(rates))
    console.log(
      side.padEnd(8),
      `${r.rate}/s`.padEnd(6),
      `of ${r.answers} good answers ${r.noLine} have no log line at all, ${r.noCpuLine} no CPU time,`,
      `${r.noIsolateLine} no isolate, ${out[id]?.[side].unknownTurn ?? 0} unknown whether first (more first ones than shown);`,
      `${r.bad} bad answers, ${r.skipped} skipped, ${r.late} late`,
    );
  console.log(
    side.padEnd(8),
    `${(looseShare * 100).toFixed(1)}% of the CPU time was in log lines without a request: shared among those open at the time`,
  );
  if (run.stopped) console.log(side.padEnd(8), `the run was stopped: ${run.stopped}`);
}
if (option("json")) fs.writeFileSync(option("json"), JSON.stringify(out, null, 1));
