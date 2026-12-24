#!/usr/bin/env node
// Splits each hosted request into CPU time, waiting for the cache, waiting for the mock API, and the network.
//   node live/analyse.mjs --next=a.json,b.json --cpu=x.json --waits=y.json [--json=out.json]
//
//   --next   runs of the Next.js app; its records hold both CPU and waits. The last one is used for CPU.
//   --cpu    a run of the Worker with tracing off: CPU and wall time, and which isolate answered
//   --waits  a run of the Worker with tracing on: what it waited for
//
// A Worker's clock stands still while its code runs, so its spans hold waiting only, and its wall time is
// CPU time + waiting + work after the response. All times are from inside the servers, in ms. Client times
// are only used for the network.
import fs from "node:fs";

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const eventsOf = (f) =>
  fs
    .readFileSync(f.replace(/\.json$/, ".events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const q = (list, p) => {
  const s = list.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const at = p * (s.length - 1);
  const low = s[Math.floor(at)];
  return low + (s[Math.ceil(at)] - low) * (at % 1);
};
const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
/** Half of the 95% interval of the mean. */
const ci = (l) =>
  l.length < 3
    ? null
    : 1.96 * Math.sqrt(l.reduce((a, x) => a + (x - mean(l)) ** 2, 0) / (l.length - 1) / l.length);
/** Time covered by at least one interval: parallel calls count once. */
const union = (spans) => {
  let total = 0,
    end = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
};
const dist = (l) => ({
  n: l.length,
  min: q(l, 0),
  p50: q(l, 0.5),
  p90: q(l, 0.9),
  mean: mean(l),
  ci: ci(l),
});
const measured = (id, bench) => new RegExp(`^${id}-\\d+$`).test(bench ?? "");
const out = {};
const at = (id, side) => ((out[id] ??= {})[side] ??= {});

const nextRows = {};
const nextRuns = arg("next").split(",").map(read);
for (const [i, run] of nextRuns.entries())
  for (const [id, s] of Object.entries(run.scenarios)) {
    const rows = (s.probe.records ?? [])
      .filter((r) => measured(id, r.id))
      .map((r) => {
        const calls = (backend) =>
          r.calls
            .filter((c) => (c[0] === "backend") === backend)
            .map((c) => [c[2], Math.min(c[3], r.wallMs)]);
        return {
          cpu: r.cpuMs,
          main: r.mainCpuMs,
          wall: r.wallMs,
          upstream: union(calls(true)),
          cache: union(calls(false)),
        };
      });
    const o = at(id, "next");
    // Waits vary from run to run, so these two are taken over all runs.
    const all = (nextRows[id] ??= []);
    all.push(...rows);
    o.pooled = {
      wall: dist(all.map((r) => r.wall)),
      upstream: dist(all.map((r) => r.upstream)),
      own: dist(all.map((r) => r.wall - r.upstream)),
    };
    if (i === nextRuns.length - 1)
      Object.assign(o, {
        cdn: rows.length === 0,
        cpu: dist(rows.map((r) => r.cpu)),
        main: dist(rows.map((r) => r.main)),
        wall: dist(rows.map((r) => r.wall)),
        upstream: dist(rows.map((r) => r.upstream)),
        cache: dist(rows.map((r) => r.cache)),
        own: dist(rows.map((r) => r.wall - r.upstream)),
        // CPU of the process that belongs to no record (work before and after the request events, garbage collection in between).
        process:
          s.before && s.before.instance === s.probe.instance
            ? (s.probe.cpuMs - s.before.cpuMs) / (s.n + 1)
            : null,
        bytes: s.bytes,
        seen: s.seen,
        network: dist(s.client.map((c, k) => (rows.length === s.n ? c[1] - rows[k].wall : c[1]))),
      });
    else o.earlierCpu = dist(rows.map((r) => r.cpu));
  }

const cpuRun = read(arg("cpu")),
  cpuEvents = eventsOf(arg("cpu"));
const markers = new Map(cpuEvents.filter((e) => e.kind === "marker").map((e) => [e.bench, e]));
{
  const traces = Map.groupBy(cpuEvents, (e) => e.trace);
  for (const [id, s] of Object.entries(cpuRun.scenarios)) {
    const roots = cpuEvents.filter(
      (e) =>
        e.kind === "invocation" &&
        measured(id, e.bench) &&
        e.service === "app" &&
        e.entrypoint === "default",
    );
    // The cached entrypoint of the store has traces of its own: spread its CPU over the requests of the window.
    const rootTraces = new Set(
      cpuEvents.filter((e) => e.kind === "invocation" && e.bench).map((e) => e.trace),
    );
    const loose =
      cpuEvents
        .filter(
          (e) =>
            e.kind === "invocation" &&
            e.scenario === id &&
            !rootTraces.has(e.trace) &&
            e.at >= s.from &&
            e.at <= s.to + 500,
        )
        .reduce((a, e) => a + (e.cpu ?? 0), 0) / s.n;
    const rows = roots.map((r) => ({
      cpu:
        loose +
        traces
          .get(r.trace)
          .filter((e) => e.kind === "invocation")
          .reduce((a, e) => a + (e.cpu ?? 0), 0),
      wall: r.wall,
      count: markers.get(r.bench)?.count,
      isolate: markers.get(r.bench)?.isolate,
      k: Number(r.bench.split("-").pop()),
      calls: traces.get(r.trace).filter((e) => e.kind === "invocation").length,
    }));
    // The first time that an isolate runs a page costs far more than later ones, warm-up requests included.
    const runs = cpuEvents
      .filter(
        (e) =>
          e.kind === "invocation" &&
          e.service === "app" &&
          e.entrypoint === "default" &&
          new RegExp(`^${id}-w?\\d+$`).test(e.bench ?? "") &&
          markers.get(e.bench)?.isolate,
      )
      .sort((x, y) => x.at - y.at)
      .map((e) => ({ e, isolate: markers.get(e.bench).isolate }));
    const known = new Set();
    const [firstRun, laterRuns] = [[], []];
    for (const { e, isolate } of runs) {
      (known.has(isolate) ? laterRuns : firstRun).push(e.cpu);
      known.add(isolate);
    }
    const by = (f) => dist(rows.filter((r) => r.count != null && f(r.count)).map((r) => r.cpu));
    Object.assign(at(id, "vinext"), {
      cpu: dist(rows.map((r) => r.cpu)),
      wall: dist(rows.map((r) => r.wall)),
      first: by((c) => c === 1),
      early: by((c) => c > 1 && c <= 10),
      warm: by((c) => c > 10),
      firstOfPage: dist(firstRun),
      laterOfPage: dist(laterRuns),
      isolates: new Set(rows.map((r) => r.isolate).filter(Boolean)).size,
      bytes: s.bytes,
      seen: s.seen,
      placement: s.client[0]?.[2],
      network: dist(rows.map((r) => s.client[r.k][1] - r.wall)),
      ttfb: dist(s.client.map((c) => c[0])),
    });
  }
}

const waitRun = read(arg("waits")),
  waitEvents = eventsOf(arg("waits"));
{
  const traces = Map.groupBy(waitEvents, (e) => e.trace);
  const fromCache = new Set(["product-cached"]);
  for (const id of Object.keys(waitRun.scenarios)) {
    const rows = waitEvents
      .filter(
        (e) =>
          e.kind === "invocation" &&
          measured(id, e.bench) &&
          e.service === "app" &&
          e.entrypoint === "default",
      )
      .map((root) => {
        const spans = traces
          .get(root.trace)
          .filter((e) => e.kind === "span" && e.service === "app" && e.start != null);
        const byId = new Map(spans.map((e) => [e.span, e]));
        const api = (e) => /bizbench-api/.test(e.name ?? ""),
          rpc = (e) => /^jsRpc/i.test(e.name ?? "");
        const owner = (e) => {
          for (let p = e; p; p = byId.get(p.parent)) if (api(p)) return p;
          return null;
        };
        // A fetch that vinext answers from its data cache has a span with the API's name too. The RPC inside would tell, but the
        // logs miss some of them. One page of the app caches its fetches, and it caches all of them.
        const cached = fromCache.has(id);
        const t = (l) => union(l.map((e) => [e.start, e.end]));
        // Some spans of the lookup are missing in the logs, so take the wait until the app's own code starts.
        const own = spans.filter(
          (e) =>
            api(e) ||
            /^(render route|getServerSideProps|executing api route|generateMetadata|start response)/.test(
              e.name ?? "",
            ),
        );
        const looksUp = spans.some((e) => rpc(e) && !owner(e));
        return {
          lookup:
            own.length && (looksUp || waitRun.scenarios[id].seen["200 MISS"])
              ? Math.min(...own.map((e) => e.start)) - Math.min(...spans.map((e) => e.start))
              : 0,
          data: cached ? t(spans.filter(api)) : 0,
          upstream: cached ? 0 : t(spans.filter(api)),
          cpu: root.cpu,
        };
      });
    Object.assign(at(id, "vinext"), {
      lookup: dist(rows.map((r) => r.lookup)),
      data: dist(rows.map((r) => r.data)),
      upstream: dist(rows.map((r) => r.upstream)),
      tracedCpu: dist(rows.map((r) => r.cpu)),
    });
  }
}

const f = (v, d = 0, w = 6) => (v == null ? "-" : v.toFixed(d)).padStart(w);
console.log(
  "Next.js on Vercel: CPU min, p50, mean, ±; process CPU per request; cache wait | vinext on Workers: CPU min, p50, mean, ±; first / 2-10 / 11+ in its isolate; isolates | waits: page lookup p50, p90, data cache p50",
);
for (const [id, { next: a, vinext: b }] of Object.entries(out))
  console.log(
    `${id.padEnd(15)}|${f(a?.cpu.min)}${f(a?.cpu.p50)}${f(a?.cpu.mean)}${f(a?.cpu.ci, 1)} ${f(a?.process)} ${f(a?.cache?.p50)} |${f(b?.cpu?.min)}${f(b?.cpu?.p50)}${f(b?.cpu?.mean)}${f(b?.cpu?.ci, 1)} |${[b?.first, b?.early, b?.warm].map((x) => `${f(x?.p50, 0, 4)} (${x?.n ?? 0})`).join("")} ${b?.isolates} |${f(b?.lookup?.p50)}${f(b?.lookup?.p90)}${f(b?.data?.p50)}`,
  );
if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify(out, null, 1));
