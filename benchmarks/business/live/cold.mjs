#!/usr/bin/env node
// First request after a quiet period, on the hosts, and then some more for comparison.
//   node live/cold.mjs [--hosts=next,vinextEast] [--requests=7] [--label=...] [--out=live/results] [--yes]
// It appends to cold.jsonl in the results folder. Without --yes it only prints the plan.
// The start of a process or isolate can't be seen from inside, so this compares client times: first minus median of the rest.
import fs from "node:fs";
import path from "node:path";
import { reserve } from "./budget.mjs";
import { origin } from "./hosts.mjs";
import { agreed, apiCalls, arg, hostOf, RESULTS } from "./measure.mjs";
const out = path.join(RESULTS, "cold.jsonl");
// A static file of each host: it opens the connection and leaves the server asleep.
const STATIC = {
  next: "/images/products/shoes.svg",
  vinextEast: "/_next/static/css/626k6wbJ.css",
  vinext: "/_next/static/css/626k6wbJ.css",
};
const REQUESTS = Number(arg("requests", 7));
const label = arg("label");
const hosts = arg("hosts", "next,vinextEast").split(",");
if (!hosts.every((target) => STATIC[target])) throw new Error("--hosts=next,vinextEast,vinext");
const last = fs.existsSync(out)
  ? fs
      .readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
  : [];
const tag = `cold${last.length}`;
const PAGE_CALLS = apiCalls("vinext")("product-ssr"); // to the mock API, a Worker
const plan = { vercel: 0, cloudflare: 0 };
for (const target of hosts) {
  // The static file, and on Vercel the records at the end.
  plan[hostOf(target)] += REQUESTS + (target === "next" ? 2 : 1);
  plan.cloudflare += REQUESTS * PAGE_CALLS;
}
if (!agreed(plan)) process.exit();
const purse = reserve(plan);
const errors = {};
const get = async (target, p, id, calls = 0) => {
  purse.spend(hostOf(target));
  if (calls) purse.spend("cloudflare", calls);
  const t0 = performance.now();
  const res = await fetch(origin(target) + p, {
    redirect: "manual",
    headers: { "user-agent": "bizbench/1.0", "x-bench-id": id },
  });
  if (res.headers.get("x-vercel-mitigated"))
    throw new Error(`Challenged by the host at ${p}: stopping`);
  errors[target] = res.status >= 400 ? (errors[target] ?? 0) + 1 : 0;
  if (errors[target] >= 3)
    throw new Error(`Three errors in a row, last ${res.status} at ${p}: stopping`);
  const first = performance.now() - t0;
  const text = await res.text();
  return {
    status: res.status,
    headersMs: +first.toFixed(1),
    totalMs: +(performance.now() - t0).toFixed(1),
    region: res.headers.get("x-vercel-id") ?? res.headers.get("cf-ray"),
    text,
  };
};
const rows = await Promise.all(
  hosts.map(async (target) => {
    // Open the connection with a file from the CDN, so that TLS is not part of the first time.
    await get(target, STATIC[target], `${tag}-open`);
    // Without this pause fetch() opens a second connection for the first page. Rows of cold.jsonl from
    // before 25 December 2026 were measured without it: their first time is too high.
    await new Promise((resolve) => setTimeout(resolve, 40));
    const seen = [];
    for (let i = 0; i < REQUESTS; i++)
      seen.push(
        await get(
          target,
          `/products/${600 + ((last.length * 7 + i) % 390)}`,
          `${tag}-${i}`,
          PAGE_CALLS,
        ),
      );
    let instance;
    if (target === "next") {
      const p = JSON.parse(
        Buffer.from(
          /id="probe">([^<]+)</.exec((await get(target, "/probe", `${tag}-probe`)).text)[1],
          "base64",
        ).toString(),
      );
      instance = {
        instance: p.instance,
        ageMs: p.ageMs,
        records: p.records
          ?.filter((r) => String(r.id).startsWith(tag))
          .map((r) => ({
            id: r.id,
            cpu: r.cpuMs,
            main: r.mainCpuMs,
            wall: r.wallMs,
            calls: r.calls,
          })),
      };
    }
    return {
      tag,
      target,
      label,
      at: new Date().toISOString(),
      requests: seen.map(({ text: _text, ...r }) => r),
      ...instance,
    };
  }),
);
purse.close();
fs.mkdirSync(RESULTS, { recursive: true });
for (const r of rows) {
  fs.appendFileSync(out, JSON.stringify(r) + "\n");
  const [a, ...b] = r.requests.map((x) => x.headersMs),
    m = b.sort((x, y) => x - y)[b.length >> 1];
  console.log(
    r.target.padEnd(11),
    "first",
    a,
    "then",
    m,
    "extra",
    (a - m).toFixed(0),
    r.requests.map((x) => x.status).join(),
    r.ageMs
      ? `process age ${(r.ageMs / 1000).toFixed(1)} s, first record cpu ${r.records?.[0]?.cpu}`
      : "",
  );
}
