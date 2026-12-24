#!/usr/bin/env node
// Makes the tables of the report from the raw results.
//   node report/data.mjs            writes report/data/*.json
// The hosted runs are not in the repository (they name the account), so their tables are only made where
// live/results/ exists; otherwise the ones in report/data/ stay as they are.
import fs from "node:fs";
import path from "node:path";
import { SCENARIOS } from "../harness/scenarios.mjs";
import { score, summarize } from "./score.mjs";
import { PATCHES, WORKERD } from "./words.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const OUT = path.join(import.meta.dirname, "data");
fs.mkdirSync(OUT, { recursive: true });
const has = (file) => fs.existsSync(path.join(ROOT, file));
const json = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
const lines = (file) =>
  has(file)
    ? fs
        .readFileSync(path.join(ROOT, file), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const median = (list) => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const round = (v, digits = 3) => (v == null ? null : Number(v.toPrecision(digits)));
const write = (name, rows, how) => {
  fs.writeFileSync(
    path.join(OUT, `${name}.json`),
    `${JSON.stringify({ rows, meta: [{ label: "How", value: how }] }, null, 1)}\n`,
  );
  console.log(name.padEnd(12), rows.length, "rows");
};
const LABEL = {
  landing: "Landing page, cached",
  "isr-product": "Product page, cached (ISR)",
  "isr-churn": "Product pages, renewed every second (ISR)",
  "product-ssr": "Product page, 3 API calls",
  "product-cached": "Product page, cached data",
  listing: "Category listing, 48 cards",
  "rsc-nav": "Click to a product (client navigation)",
  "server-action": "Add to cart (Server Action)",
  "admin-table": "Admin table, 500 rows",
  dashboard: "Dashboard, 4 streamed widgets",
  "orders-db": "Orders from Postgres",
  account: "Account page, signed in",
  "account-redirect": "Redirect to login",
  "api-login": "Login (bcrypt)",
  blog: "Blog post, Markdown and code",
  "og-image": "Social image (PNG)",
  "api-json": "JSON search API",
  "api-order": "Create order API",
  "api-webhook": "Payment webhook",
  "api-bff": "API over 5 other APIs",
  "api-chat": "Chat stream, 50 chunks",
  "api-csv": "CSV export, 20,000 rows",
  "api-upload": "1 MB upload",
  "pages-ssr": "Product page (Pages Router)",
  "pages-api": "JSON API (Pages Router)",
  mixed: "Mixed shop traffic",
};
const ids = SCENARIOS.map((s) => s.id).filter((id) => LABEL[id]);
const group = Object.fromEntries(SCENARIOS.map((s) => [s.id, s.group]));

// --- One machine, one core ----------------------------------------------------------------------
const VARIANTS = {
  today: "base",
  fixed: "final",
  tuned: "final-all",
  next: "next-26",
  next24: "next-24",
  nodeToday: "node-base",
  nodeFixed: "node-final",
};
/** Cached pages are answered without rendering; their numbers behave unlike all others. */
const CACHED = new Set(["landing", "isr-product", "isr-churn"]);
/** Mixed traffic repeats the other requests, and the CPU time of pages renewed by time depends on the time as well. */
const NOT_IN_MEAN = new Set(["mixed", "isr-churn"]);
const runs = [...lines("results/ab-key.jsonl"), ...lines("results/ab-rest.jsonl")].filter(
  (r) => !r.error && !r.skipped && !r.suspect,
);
const of = (scenario, variant) =>
  runs.filter((r) => r.scenario === scenario && r.variant === variant);
/** Ratios of the same round, since the machine drifts from round to round. */
const underLoad = (r) => r.cpuMsPerReq;
const oneByOne = (r) => r.solo?.cpuMsPerReq;
const ratios = (scenario, a, b, pick = underLoad) =>
  of(scenario, a)
    .map((r) => [r, of(scenario, b).find((x) => x.round === r.round)])
    .filter(([, y]) => y)
    .map(([x, y]) => pick(x) / pick(y))
    .filter(Number.isFinite);
const local = [];
for (const id of ids) {
  if (!of(id, "base").length) continue;
  const row = {
    id,
    page: LABEL[id],
    group: group[id],
    kind: CACHED.has(id) ? "cached" : "other",
    inMean: !NOT_IN_MEAN.has(id),
    rounds: of(id, "base").length,
  };
  for (const [name, variant] of Object.entries(VARIANTS)) {
    const cells = of(id, variant);
    row[`${name}Cpu`] = round(median(cells.map((r) => r.cpuMsPerReq)));
    row[`${name}Solo`] = round(median(cells.map(oneByOne)));
    row[`${name}Alone`] = round(median(cells.map((r) => r.solo?.total?.p50)));
    row[`${name}Mb`] = round(median(cells.map((r) => r.rssLoad)));
  }
  for (const name of ["today", "fixed", "tuned", "nodeToday", "nodeFixed"]) {
    const list = ratios(id, VARIANTS[name], VARIANTS.next);
    row[`${name}SoloRatio`] = round(median(ratios(id, VARIANTS[name], VARIANTS.next, oneByOne)));
    row[`${name}Ratio`] = round(median(list));
    row[`${name}Low`] = list.length ? round(Math.min(...list)) : null;
    row[`${name}High`] = list.length ? round(Math.max(...list)) : null;
  }
  row.change = round(median(ratios(id, "final", "base")) - 1);
  local.push(row);
}
write(
  "local",
  local,
  "Medians of the rounds in results/ab-key.jsonl and results/ab-rest.jsonl. CPU ms per request under full load on one core; " +
    "Solo: CPU ms per request with one request at a time; Alone: response time then, waits for the test API included; Mb: memory of the process right after the load. " +
    "Ratio: CPU time over that of Next.js in the same round, Low and High over the rounds, SoloRatio with one request at a time. inMean: counted in the averages. next is Next.js 16.5.3 on Node.js 26, next24 on Node.js 24. today is vinext 1.4.9 on workerd, " +
    "fixed with patches 1 to 10, tuned also with a workerd whose byte copies are fast, a V8 semi-space of 32 MB and the autogate BODY_BUFFER_EXTERNAL_MEMORY; nodeToday and nodeFixed are vinext on Node.js 26.",
);

// --- Cold starts on this machine -----------------------------------------------------------------
if (has("results/coldstart.json")) {
  write(
    "cold-local",
    json("results/coldstart.json"),
    "Process start to the end of the first response, on one core. ms is the average of two medians of 8 starts each.",
  );
}

// --- What a browser loads -------------------------------------------------------------------------
{
  const rows = json("results/pageweight.json").filter((r) => r.variant);
  const pick = (page, variant) => rows.find((r) => r.page === page && r.variant === variant);
  write(
    "weight",
    [...new Set(rows.map((r) => r.page))].map((page) => {
      const row = { id: page, page: LABEL[page] };
      for (const variant of ["today", "fixed", "next"]) {
        const w = pick(page, variant);
        for (const [name, key] of [
          ["Js", "js"],
          ["Html", "html"],
          ["Prefetched", "prefetched"],
        ])
          row[variant + name] = round(w[key] / 1024);
        row[`${variant}Requests`] = w.requests;
      }
      return row;
    }),
    "First visit in Chromium: KB after gzip -6 of JavaScript, of the document, and of what the page loads for the next pages.",
  );
}

// --- Compression by the Node.js servers themselves -------------------------------------------------
{
  const own = lines("results/ab-compression.jsonl").filter((r) => !r.error && !r.suspect);
  const eleven = lines("results/ab-zstd.jsonl").filter((r) => !r.error && !r.suspect);
  const cell = (list, id, variant) =>
    round(
      median(
        list.filter((r) => r.scenario === id && r.variant === variant).map((r) => r.cpuMsPerReq),
      ),
    );
  if (own.length)
    write(
      "compression",
      [...new Set(own.map((r) => r.scenario))].map((id) => ({
        id,
        page: LABEL[id],
        nextPlain: cell(own, id, "next-plain"),
        nextGzip: cell(own, id, "next-gzip"),
        nextBrowser: cell(own, id, "next-chrome"),
        vinextToday: cell(own, id, "node-base-chrome"),
        vinextPlain: cell(own, id, "node-final-plain"),
        vinextGzip: cell(own, id, "node-final-gzip"),
        vinextBrowser: cell(own, id, "node-final-chrome"),
        vinextEleven: cell(eleven, id, "node-patch11"),
        vinextTen: cell(eleven, id, "node-final-chrome"),
        nextEleven: cell(eleven, id, "next-chrome"),
      })),
      "CPU ms per request on one core at full load, Node.js 26, medians of two rounds of results/ab-compression.jsonl. Plain: the client accepts no compression; " +
        "Browser: it accepts what Chrome does (gzip, deflate, br, zstd), which vinext answers with zstd and Next.js with gzip. vinext has patches 1 to 10, Today none; " +
        "vinextEleven also patch 11, and vinextTen without it, both from a later run of three rounds (results/ab-zstd.jsonl), as is nextEleven: Next.js in that run.",
    );
}

// --- Patches, one group after another ---------------------------------------------------------------
{
  const steps = lines("results/ab-steps.jsonl").filter((r) => !r.error && !r.suspect);
  const order = ["base", "step01", "step03", "step05", "step08", "final"];
  const cell = (s, v) =>
    median(steps.filter((r) => r.scenario === s && r.variant === v).map((r) => r.cpuMsPerReq));
  const scenarios = [...new Set(steps.map((r) => r.scenario))];
  if (steps.length)
    write(
      "steps",
      scenarios.map((id) => ({
        id,
        page: LABEL[id],
        ...Object.fromEntries(order.map((v) => [v, round(cell(id, v))])),
      })),
      "CPU ms per request on workerd after patches 1, 1 to 3, 1 to 5, 1 to 8 and 1 to 10. Medians of the rounds in results/ab-steps.jsonl.",
    );
}

// --- Hosted ---------------------------------------------------------------------------------------
if (has("live/results/live.json")) {
  const live = json("live/results/live.json");
  const cost = json("live/results/cost.json");
  write(
    "live",
    ids
      .filter((id) => live[id])
      .map((id) => {
        const { next: v, vinext: w } = live[id];
        return {
          id,
          page: LABEL[id],
          vercelCdn: v.cdn,
          vercelCpu: v.cdn ? null : round(v.cpu.p50),
          vercelCpuMean: v.cdn ? null : round(v.process ?? v.cpu.mean),
          vercelCache: v.cdn ? null : round(v.cache.p50),
          vercelApi: v.cdn ? null : round(v.upstream.p50),
          vercelWall: v.cdn ? null : round(v.wall.p50),
          workersCpu: round(w.cpu.p50),
          workersCpuMin: round(w.cpu.min),
          workersCpuMean: round(w.cpu.mean),
          workersFirst: round(w.firstOfPage.p50),
          workersLater: round(w.laterOfPage.p50),
          workersCache: round(w.lookup.p50),
          workersCacheP90: round(w.lookup.p90),
          workersData: round(w.data.p50),
          workersApi: round(w.upstream.p50),
          isolates: w.isolates,
          requests: w.cpu.n,
        };
      }),
    "40 requests per page and host on 22 December 2026, one at a time, 20 for the CSV export and the upload. Medians in ms; Mean of all CPU time of the process on Vercel, " +
      "and of all invocations on Workers. Cache and Api are the times in which at least one such call was open; First and Later: CPU time of the app alone, the first time that an isolate ran the page and after that, warm-up requests included; the clock of a Worker stands still while its code runs, that of Vercel does not.",
  );
  write(
    "cost",
    ids
      .filter((id) => cost[id])
      .map((id) => ({
        id,
        page: LABEL[id],
        vercel: round(cost[id].vercel.total),
        vercelCompute: round(cost[id].vercel.compute),
        vercelTransfer: round(cost[id].vercel.origin),
        workers: round(cost[id].workers.total),
        times: round(cost[id].vercel.total / cost[id].workers.total),
      })),
    "US dollars per million requests at list prices of 22 December 2026 (live/cost.mjs has the prices and assumptions), from the CPU time measured on the hosts with vinext 1.4.9. " +
      "Plan fees, included amounts, logs and transfer are left out. vercelCompute is without the CDN request fee of $2. vercelTransfer is what Vercel would add for the way " +
      "from the function to its CDN if nothing is compressed there; Workers have no such fee.",
  );
}
if (has("live/results/ab-summary.json")) {
  const ab = json("live/results/ab-summary.json");
  // Both runs on Vercel: its first bytes differed by up to 50 ms between them.
  const vercel = fs
    .readdirSync(path.join(ROOT, "live/results"))
    .filter((f) => /^next-2026-12-22T15-(12|45)/.test(f))
    .map((f) => json(`live/results/${f}`));
  const live = json("live/results/live.json");
  write(
    "live-ab",
    ids
      .filter((id) => ab[id])
      .map((id) => {
        const { before: b, after: a, change } = ab[id];
        const { next: v, vinext: w } = live[id];
        /** Whether the 95% interval of the change leaves out zero. */
        const clear = (i) => i.low > 0 || i.high < 0;
        return {
          id,
          page: LABEL[id],
          requests: b.wall.n,
          wallBefore: round(b.wall.p50),
          wallAfter: round(a.wall.p50),
          wallVercel: v.cdn ? null : round(v.pooled.wall.p50),
          wallClear: clear(change.wall) ? "yes" : "no",
          wallLow: round(change.wall.low),
          wallHigh: round(change.wall.high),
          apiVercel: v.cdn ? null : round(v.pooled.upstream.p50),
          ownVercel: v.cdn ? null : round(v.pooled.own.p50),
          apiWorkers: round(w.upstream.p50),
          wallP90Before: round(b.wall.p90),
          wallP90After: round(a.wall.p90),
          cpuBefore: round(b.cpu.p50),
          cpuAfter: round(a.cpu.p50),
          cpuMeanBefore: round(b.cpu.mean),
          cpuMeanAfter: round(a.cpu.mean),
          cpuMeanVercel: v.cdn ? null : round(v.process ?? v.cpu.mean),
          cpuClear: clear(change.cpu) ? "yes" : "no",
          firstByteBefore: round(b.client.p50),
          firstByteAfter: round(a.client.p50),
          firstByteVercel: round(
            median(vercel.flatMap((run) => run.scenarios[id].client.map((c) => c[0]))),
          ),
        };
      }),
    "Requests per page and Worker on 23 December 2026, sent alternately to vinext 1.4.9 and to the patched build, both placed in us-east-1. " +
      "Medians in ms: wall is the time inside the Worker, work after the answer included; firstByte the time at the client. Low and High are the 95% interval of the change, Clear whether it leaves out zero. " +
      "The Vercel columns are from the day before: 80 requests in two runs for wall and firstByte, 40 for the CPU time. api is the wait for the test API, own the time without it.",
  );
}
if (has("live/results/cold.jsonl")) {
  const NAME = {
    next: "Next.js on Vercel",
    vinextEast: "vinext today",
    vinext: "with patches",
  };
  const rows = lines("live/results/cold.jsonl")
    .filter((r) => r.target !== "vinext" || r.label)
    .map((r) => ({
      app:
        r.label === "fixed-eager" && r.target === "vinext"
          ? "with patches, code loaded early"
          : NAME[r.target],
      at: r.at,
      first: round(r.requests[0].headersMs),
      second: round(r.requests[1].headersMs),
    }));
  write(
    "cold-live",
    rows,
    "First and second request after at least 20 minutes without any, ms to the first byte at the client, connection already open. Next.js: four samples on 22 December; vinext: 22 and 23 December. " +
      "Code loaded early: patch 2 switched on.",
  );
}

// --- What the page says in sentences, and vinext against Next.js in one table ----------------------
{
  const read = (name) => {
    const file = path.join(OUT, `${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).rows : [];
  };
  const tables = {
    local,
    cost: read("cost"),
    live: read("live"),
    liveAb: read("live-ab"),
    coldLive: read("cold-live"),
    coldLocal: read("cold-local"),
    weight: read("weight"),
    compression: read("compression"),
    relay: has("results/relay.json") ? json("results/relay.json") : undefined,
  };
  const summary = summarize(tables);
  write(
    "summary",
    [summary],
    "Geometric means of the ratios in local.json over the rows with inMean, and ranges over cost.json, live.json and live-ab.json. hosted: mean CPU time over that on Vercel. relay: CPU ms from results/relay.json.",
  );
  write(
    "score",
    score({ summary, ...tables }),
    "From the other tables: medians, and geometric means for the CPU ratios (Next.js = 1). Ahead: vinext with the patches against Next.js, even if less than 10% apart (20% for the compressed JSON API). " +
      "The price with the patches is calculated from the CPU time of 23 December, without the page cache lookup.",
  );
}

write(
  "patches",
  PATCHES,
  "Written by hand. experiments/README.md names the pull requests of each patch. The figures are from the other tables of this report.",
);
write(
  "workerd",
  WORKERD,
  "Written by hand. The patches are in experiments/workerd; CPU time and memory from results/ab-key.jsonl, text decoding from experiments/textdecoder.",
);
