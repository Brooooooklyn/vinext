#!/usr/bin/env node
// First request after a quiet period, on both hosts, and then six more for comparison.
//   node live/cold.mjs [--paths=/products/,/api/products?limit=50] [--spent=spent.json]     appends to results/cold.jsonl
// The start of a process or isolate can't be seen from inside, so this compares client times: first minus median of the rest.
import fs from "node:fs";
import path from "node:path";
const LIVE = import.meta.dirname;
const state = JSON.parse(fs.readFileSync(path.join(LIVE, "state.json"), "utf8"));
const spentFile = path.join(LIVE, "spent.json");
const out = path.join(LIVE, "results/cold.jsonl");
// A static file of each host: it opens the connection and leaves the server asleep.
const STATIC = { next: "/images/products/shoes.svg", vinextEast: "/_next/static/css/626k6wbJ.css" };
const hosts = {
  next: `https://${state.names.next}.vercel.app`,
  vinextEast: `https://${state.names.vinextEast}.${state.workersSubdomain}.workers.dev`,
};
const last = fs.existsSync(out)
  ? fs
      .readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
  : [];
const spent = JSON.parse(fs.readFileSync(spentFile, "utf8"));
if (Math.max(spent.vercel, spent.cloudflare) > 9_900)
  throw new Error("The request limit is reached");
const tag = `cold${last.length}`;
const get = async (origin, p, id) => {
  const t0 = performance.now();
  const res = await fetch(origin + p, {
    headers: { "user-agent": "bizbench/1.0", "x-bench-id": id },
  });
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
  Object.entries(hosts).map(async ([target, origin]) => {
    // Open the connection with a file from the CDN, so that TLS is not part of the first time.
    await get(origin, STATIC[target], `${tag}-open`);
    const seen = [];
    for (let i = 0; i < 7; i++)
      seen.push(
        await get(origin, `/products/${600 + ((last.length * 7 + i) % 390)}`, `${tag}-${i}`),
      );
    let instance;
    if (target === "next") {
      const p = JSON.parse(
        Buffer.from(
          /id="probe">([^<]+)</.exec((await get(origin, "/probe", `${tag}-probe`)).text)[1],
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
      at: new Date().toISOString(),
      requests: seen.map(({ text: _text, ...r }) => r),
      ...instance,
    };
  }),
);
spent.vercel += 9;
spent.cloudflare += 8 + 14 * 3;
fs.writeFileSync(spentFile, JSON.stringify(spent));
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
