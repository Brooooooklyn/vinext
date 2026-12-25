#!/usr/bin/env node
// Downloads Cloudflare's logs and traces for one results file of measure.mjs.
//   node live/collect.mjs results/vinextEast-....json   ->  the same name with .events.jsonl
// Only the fields that analyse.mjs needs. Run it half a minute after the measurement: logs arrive late.
import fs from "node:fs";
if (process.env.BENCH_LOCAL) throw new Error("BENCH_LOCAL is set: there are no logs to download");
const file = process.argv[2];
const run = JSON.parse(fs.readFileSync(file, "utf8"));
const state = JSON.parse(fs.readFileSync(new URL("state.json", import.meta.url), "utf8"));
const service = state.names[run.target];
const URL_ = `https://api.cloudflare.com/client/v4/accounts/${state.cloudflareAccount}/workers/observability/telemetry/query`;
const LIMIT = 2000;

async function query(from, to, depth = 0) {
  const res = await fetch(URL_, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      queryId: "bizbench",
      timeframe: { from, to },
      view: "events",
      limit: LIMIT,
      parameters: {
        datasets: [],
        filters: [
          { key: "$metadata.service", operation: "includes", type: "string", value: service },
        ],
      },
    }),
  });
  if (res.status === 429 && depth < 12) {
    await new Promise((r) => setTimeout(r, 5000));
    return query(from, to, depth + 1);
  }
  const json = await res.json();
  if (!json.success) throw new Error(JSON.stringify(json.errors));
  const events = json.result?.events?.events ?? [];
  // Too many for one answer: split the window.
  if (events.length >= LIMIT && to - from > 50) {
    const middle = Math.floor((from + to) / 2);
    return [...(await query(from, middle, depth + 1)), ...(await query(middle + 1, to, depth + 1))];
  }
  return events;
}

const out = [];
const seen = new Set();
for (const [scenario, s] of Object.entries(run.scenarios)) {
  for (const e of await query(s.from - 200, s.to + 1500)) {
    const marker =
      /"bench":"([^"]+)","isolate":"(\w+)","count":(\d+)(?:,"reads":(\d+))?/.exec(
        typeof e.source === "string" ? e.source : JSON.stringify(e.source ?? ""),
      ) ??
      (e.source?.bench
        ? [0, e.source.bench, e.source.isolate, e.source.count, e.source.reads]
        : null);
    if (marker && !seen.has(e.$metadata.id)) {
      seen.add(e.$metadata.id);
      out.push({
        kind: "marker",
        scenario,
        trace: e.$metadata.traceId,
        bench: marker[1],
        isolate: marker[2],
        count: Number(marker[3]),
        reads: marker[4] == null ? undefined : Number(marker[4]),
      });
      continue;
    }
    const m = e.$metadata;
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    const w = e.$workers;
    const src = typeof e.source === "object" ? e.source : {};
    out.push(
      w?.wallTimeMs != null && m.type === "cf-worker-event"
        ? {
            kind: "invocation",
            scenario,
            trace: m.traceId,
            service: m.service.replace(service, "app"),
            entrypoint: w.entrypoint ?? "default",
            model: w.executionModel,
            cpu: w.cpuTimeMs,
            wall: w.wallTimeMs,
            outcome: w.outcome,
            bench: w.event?.request?.headers?.["x-bench-id"],
            status: w.event?.response?.status,
            at: e.timestamp,
          }
        : {
            kind: m.type,
            scenario,
            trace: m.traceId,
            service: (m.service ?? "").replace(service, "app"),
            name: m.spanName,
            span: m.spanId,
            parent: m.parentSpanId,
            start: src.startTime,
            end: src.endTime,
            startNs: m.startTimeNs,
            endNs: m.endTimeNs,
            colo: src.cloudflare?.colo,
            seq: src.cloudflare?.invocation?.sequence?.number,
            message: m.type === "span" ? undefined : String(m.message ?? "").slice(0, 200),
          },
    );
  }
  process.stdout.write(`${scenario} ${out.length}\n`);
}
fs.writeFileSync(
  file.replace(/\.json$/, ".events.jsonl"),
  out.map((o) => JSON.stringify(o)).join("\n"),
);
