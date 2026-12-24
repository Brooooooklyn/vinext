// What the report says in sentences (summary), and vinext against Next.js in one table (score).
// Both are calculated from the other tables of the report.
import { NEXT_STEP } from "./words.mjs";

const median = (list) => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const round = (v, digits = 3) => (v == null ? null : Number(v.toPrecision(digits)));
const geometricMean = (list) => {
  const l = list.filter((v) => v > 0);
  return l.length ? Math.exp(l.reduce((a, v) => a + Math.log(v), 0) / l.length) : null;
};
const byId = (table, id) => table.find((r) => r.id === id) ?? {};

const ms = (v) => (v == null ? null : `${Math.round(v).toLocaleString("en-US")} ms`);
const msFine = (v) => (v == null ? null : `${v.toFixed(1)} ms`);
const times = (v) => (v == null ? null : `${v.toFixed(2)}×`);
const kb = (v) => (v == null ? null : `${v < 20 ? v.toFixed(1) : Math.round(v)} KB`);
const usd = (v) => (v == null ? null : `$${v.toFixed(2)}`);

/** CPU time on the hosts against Vercel, for the requests that reach a server on both. */
function hosted(liveAb, key) {
  return liveAb.filter((r) => r.cpuMeanVercel != null).map((r) => r[key] / r.cpuMeanVercel);
}

export function summarize({ local, cost, live, liveAb, relay }) {
  const counted = local.filter((r) => r.inMean);
  const cached = counted.filter((r) => r.kind === "cached");
  const other = counted.filter((r) => r.kind === "other");
  const mean = (rows, key) => round(geometricMean(rows.map((r) => r[key])));
  const served = live.filter((r) => r.vercelCpuMean != null);
  const full = live.filter((r) => r.requests === 40);
  const after = hosted(liveAb, "cpuMeanAfter");
  const row = {
    requests: counted.length,
    cachedRequests: cached.length,
    otherRequests: other.length,
    costPages: cost.length,
    costCheaper: cost.filter((r) => r.workers < r.vercel).length,
    costLow: round(Math.min(...cost.map((r) => r.times))),
    costHigh: round(Math.max(...cost.map((r) => r.times))),
    computeCheaper: cost.filter((r) => r.vercelCompute < r.workers).length,
    isolatesLow: Math.min(...full.map((r) => r.isolates)),
    isolatesHigh: Math.max(...full.map((r) => r.isolates)),
    hostedServed: served.length,
    hostedMore: served.filter((r) => r.vercelCpuMean < r.workersCpuMean).length,
    hostedToday: round(geometricMean(served.map((r) => r.workersCpuMean / r.vercelCpuMean))),
    hostedFixedLow: round(Math.min(...after), 2),
    hostedFixedHigh: round(Math.max(...after), 2),
    hostedFixedRequests: after.length,
  };
  for (const name of ["today", "fixed", "tuned", "nodeToday", "nodeFixed"]) {
    row[`${name}All`] = mean(counted, `${name}Ratio`);
    row[`${name}Cached`] = mean(cached, `${name}Ratio`);
    row[`${name}Other`] = mean(other, `${name}Ratio`);
    row[`${name}Solo`] = mean(counted, `${name}SoloRatio`);
  }
  // vinext ran on Node.js for some of the requests only, so its workerd figures are given for those as well.
  const onNode = counted.filter((r) => r.nodeTodayRatio != null);
  row.nodeRequests = onNode.length;
  row.nodeTodayOnWorkerd = mean(onNode, "todayRatio");
  row.nodeFixedOnWorkerd = mean(onNode, "fixedRatio");
  // An answer of another server that a route passes on unchanged.
  for (const { variant, cpuMs } of relay?.series[0].rows ?? []) {
    const name = { "vinext-today": "Today", "vinext-patched": "Fixed", next: "Next" }[variant];
    if (name) row[`relay${name}`] = round(cpuMs);
  }
  return row;
}

export function score({ summary, cost, liveAb, coldLive, coldLocal, weight, compression }) {
  const rows = [];
  /** Smaller is better in every row. Less than 10% apart counts as even. */
  const add = (id, measure, format, [today, fixed, next], margin = 0.1) => {
    const mine = fixed ?? today;
    if (mine == null || next == null) return;
    rows.push({
      id,
      measure,
      today: format(today) ?? "–",
      fixed: format(fixed) ?? "–",
      next: format(next),
      ahead:
        mine < next * (1 - margin) ? "vinext" : mine > next * (1 + margin) ? "Next.js" : "even",
      step: NEXT_STEP[id],
    });
  };
  const s = summary;
  add("cached", "CPU time, cached pages, one core at full load", times, [
    s.todayCached,
    s.fixedCached,
    1,
  ]);
  add("other", "CPU time, all other requests, one core at full load", times, [
    s.todayOther,
    s.fixedOther,
    1,
  ]);
  add("solo", "CPU time, one request at a time on one core", times, [s.todaySolo, s.fixedSolo, 1]);
  add(
    "hosted",
    `CPU time on the hosts, with little traffic, ${s.hostedFixedRequests} kinds of request`,
    times,
    [
      geometricMean(hosted(liveAb, "cpuMeanBefore")),
      geometricMean(hosted(liveAb, "cpuMeanAfter")),
      1,
    ],
  );
  const wall = (id) => {
    const r = byId(liveAb, id);
    return [r.wallBefore, r.wallAfter, r.wallVercel];
  };
  // The test API is a Worker, so Vercel waits longer for it: compare the time without that wait.
  const page3 = byId(liveAb, "product-ssr");
  add("product", "Time in the server, product page, without the wait for its 3 API calls", ms, [
    page3.wallBefore - page3.apiWorkers,
    page3.wallAfter - page3.apiWorkers,
    page3.ownVercel,
  ]);
  add("data", "Time in the server, product page from cached data", ms, wall("product-cached"));
  add("admin", "Time in the server, admin table", ms, wall("admin-table"));
  const landing = byId(liveAb, "landing");
  add("firstByte", "First byte of the cached landing page", ms, [
    landing.firstByteBefore,
    landing.firstByteAfter,
    landing.firstByteVercel,
  ]);
  const start = (id) => byId(coldLocal, `${id}|product-ssr`).ms;
  add("coldLocal", "Cold start on one machine, product page", ms, [
    start("vinext-workerd|today"),
    start("vinext-workerd|fixed"),
    start("next-vercel-fn|bytecode") ?? start("next-vercel-fn|today"),
  ]);
  const cold = (key) =>
    ["vinext today", "with patches", "Next.js on Vercel"].map((app) =>
      median(coldLive.filter((r) => r.app === app).map((r) => r[key])),
    );
  add("coldFirst", "First request after 20 quiet minutes, on the hosts", ms, cold("first"));
  add("coldSecond", "The request after that one", ms, cold("second"));
  const page = byId(weight, "landing");
  add("javascript", "JavaScript on a first visit, landing page", kb, [
    page.todayJs,
    page.fixedJs,
    page.nextJs,
  ]);
  add("ahead", "Loaded ahead for the next pages, landing page", kb, [
    page.todayPrefetched,
    page.fixedPrefetched,
    page.nextPrefetched,
  ]);
  const api = byId(compression, "api-json");
  // A single request on one machine: less than 20% apart means nothing.
  const compressed = [api.vinextToday, api.vinextEleven, api.nextEleven];
  add(
    "compression",
    "CPU time, JSON API that a Node.js server compresses for Chrome",
    msFine,
    compressed,
    0.2,
  );
  const price = byId(cost, "product-ssr");
  const cpu = byId(liveAb, "product-ssr").cpuMeanAfter;
  // With the patches the page makes no lookup: $0.30 for the request to the Worker, and its CPU time.
  add("cost", "Price of a million product pages", usd, [
    price.workers,
    cpu == null ? null : 0.3 + cpu * 0.02,
    price.vercel,
  ]);
  return rows;
}
