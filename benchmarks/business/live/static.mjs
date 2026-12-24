#!/usr/bin/env node
// What a static file costs in waiting time, compared with a page that starts the Worker or function:
// time until the response headers arrive over a connection that is already open, all variants in turn.
// Then the landing page's scripts and styles as they are downloaded from each host.
//
//   node live/static.mjs [--n=30] [--warm=2]        writes results/static-<time>.json
//
// `/_next/static/bench/landing.html` is the landing page's HTML, deployed as a plain file by hand.
// Requests count in live/spent.json, with the same limits as live/measure.mjs.
import fs from "node:fs";
import path from "node:path";

const LIVE = import.meta.dirname;
const MAX_TOTAL = { vercel: 10_000, cloudflare: 10_740 };
const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const N = Number(arg("n", 30));
const WARM = Number(arg("warm", 2));
const state = JSON.parse(fs.readFileSync(path.join(LIVE, "state.json"), "utf8"));
const worker = (name) => `https://${state.names[name]}.${state.workersSubdomain}.workers.dev`;
const ORIGINS = {
  next: `https://${state.names.next}.vercel.app`,
  vinextEast: worker("vinextEast"),
  vinext: worker("vinext"),
};
const spentFile = path.join(LIVE, "spent.json");
const spent = JSON.parse(fs.readFileSync(spentFile, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(target, pathname) {
  const host = target === "next" ? "vercel" : "cloudflare";
  if (++spent[host] > MAX_TOTAL[host]) throw new Error(`The limit for ${host} is reached`);
  fs.writeFileSync(spentFile, JSON.stringify(spent));
  const start = performance.now();
  const res = await fetch(ORIGINS[target] + pathname, {
    headers: { "accept-encoding": "br, gzip", accept: "text/html,*/*" },
  });
  const headers = performance.now() - start;
  const body = await res.text();
  if (res.status !== 200) throw new Error(`${target} ${pathname}: ${res.status}`);
  return {
    headers,
    end: performance.now() - start,
    cache: res.headers.get("cf-cache-status") ?? res.headers.get("x-vercel-cache"),
    app: res.headers.get("x-vinext-cache") ?? res.headers.get("x-nextjs-cache"),
    place: (res.headers.get("cf-ray") ?? res.headers.get("x-vercel-id"))
      ?.split(/-|::/)
      .at(res.headers.get("cf-ray") ? -1 : 0),
    encoding: res.headers.get("content-encoding"),
    transferred: Number(res.headers.get("content-length")) || null,
    body,
  };
}

const files = (html) => [
  ...new Set(
    [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?]+\.(?:js|css))/g)].map((m) => m[1]),
  ),
];
const pages = {};
for (const target of Object.keys(ORIGINS)) pages[target] = await get(target, "/");
const firstScript = (t) => files(pages[t].body).find((f) => f.endsWith(".js"));
const CASES = [
  ["vinextEast", "/", "page"],
  ["vinext", "/", "page"],
  ["vinextEast", "/_next/static/bench/landing.html", "page as a file"],
  ["vinextEast", firstScript("vinextEast"), "script"],
  ["next", "/", "page"],
  ["next", firstScript("next"), "script"],
];
const plannedCf = 4 * (N + WARM);
console.log(
  `${plannedCf} timed requests to Cloudflare, ${MAX_TOTAL.cloudflare - spent.cloudflare} left`,
);
if (spent.cloudflare + plannedCf > MAX_TOTAL.cloudflare) throw new Error("That is over the limit");
const rows = CASES.map(([target, pathname, kind]) => ({ target, pathname, kind, samples: [] }));
for (let i = -WARM; i < N; i++) {
  for (const row of i % 2 ? rows : rows.toReversed()) {
    const { body, ...sample } = await get(row.target, row.pathname);
    if (i >= 0) row.samples.push({ ...sample, bytes: body.length });
    await sleep(40);
  }
}
const loads = {};
for (const target of Object.keys(ORIGINS)) {
  const list = files(pages[target].body);
  if (target !== "next" && spent.cloudflare + list.length > MAX_TOTAL.cloudflare) {
    console.log(`${target}: page weight skipped, ${list.length} files`);
    continue;
  }
  loads[target] = [];
  for (const file of list) {
    const { body, transferred, encoding } = await get(target, file);
    loads[target].push({ file, bytes: Buffer.byteLength(body), transferred, encoding });
  }
}
const out = path.join(
  LIVE,
  "results",
  `static-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
);
fs.writeFileSync(out, JSON.stringify({ rows, loads }, null, 1));
const at = (list, q) => list.toSorted((a, b) => a - b)[Math.floor((list.length - 1) * q)];
for (const { target, kind, samples } of rows) {
  const h = samples.map((s) => s.headers);
  const tally = {};
  for (const s of samples) {
    const key = [s.cache, s.app, s.place, s.encoding].join(" ");
    tally[key] = (tally[key] ?? 0) + 1;
  }
  console.log(
    target.padEnd(11),
    kind.padEnd(15),
    `headers p25 ${at(h, 0.25).toFixed(1)} median ${at(h, 0.5).toFixed(1)} p90 ${at(h, 0.9).toFixed(1)} ms,`,
    `end ${at(
      samples.map((s) => s.end),
      0.5,
    ).toFixed(1)}`,
    JSON.stringify(tally),
  );
}
for (const [target, list] of Object.entries(loads)) {
  const js = list.filter((f) => f.file.endsWith(".js"));
  console.log(
    target.padEnd(11),
    js.length,
    "scripts",
    js.reduce((a, f) => a + f.bytes, 0),
    "bytes, transferred",
    js.every((f) => f.transferred) ? js.reduce((a, f) => a + f.transferred, 0) : "unknown",
    js[0]?.encoding,
  );
}
console.log(JSON.stringify(spent));
