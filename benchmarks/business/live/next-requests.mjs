// captured-next.json without a browser: the navigation and the action that the local build of the same
// source sends, with the action id of the hosted build, which its public JavaScript contains.
//   node live/next-requests.mjs --yes       at most 43 requests to Vercel, and 3 calls to the test API
import fs from "node:fs";
import { reserve } from "./budget.mjs";
import * as hosts from "./hosts.mjs";
const origin = hosts.origin("next");
/** The most scripts that are read of the page. */
const MAX_FILES = 40;
const plan = { vercel: 1 + MAX_FILES + 2, cloudflare: 3 };
if (!process.argv.includes("--yes")) {
  console.log(
    `At most ${plan.vercel} requests to Vercel and ${plan.cloudflare} to Cloudflare. Add --yes`,
  );
  process.exit();
}
const purse = reserve(plan);
let count = 0;
/** `calls`: to the test API, which runs on Cloudflare. */
async function get(path, calls = 0, options = {}) {
  purse.spend("vercel");
  purse.spend("cloudflare", calls);
  const res = await fetch(origin + path, {
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
    ...options,
    headers: { ...headers, ...options.headers, "x-bench-id": `record-${Date.now()}-${count++}` },
  });
  if (res.headers.get("x-vercel-mitigated")) throw new Error("Challenged by the host: stopping");
  return res;
}
const local = JSON.parse(
  fs.readFileSync(new URL("../harness/captured/next-node.json", import.meta.url)),
);
const headers = { "user-agent": "bizbench/1.0" };
const html = await (await get("/category/shoes?page=2&sort=price", 1)).text();
const chunks = [...new Set([...html.matchAll(/\/_next\/static\/[^"\\ ]+?\.js/g)].map((m) => m[0]))];
const ids = new Map();
for (const c of chunks.slice(0, MAX_FILES)) {
  const js = await (await get(c)).text();
  for (const m of js.matchAll(/createServerReference\)?\("([0-9a-f]{40,44})"[^)]*?"(\w+)"\)/g))
    ids.set(m[2], m[1]);
}
console.log({ chunks: chunks.length, ids: [...ids] });
const clean = (r) => {
  const h = Object.fromEntries(
    Object.entries(r.headers)
      .filter(([k]) => !/^(user-agent|accept-encoding|cookie|sec-ch|x-deployment)/.test(k))
      .map(([k, v]) => [k, v.replaceAll("http://127.0.0.1:8600", origin)]),
  );
  return { scenario: r.scenario, method: r.method, path: r.path, headers: h, body: r.body };
};
const nav = clean(local.find((r) => r.scenario === "rsc-nav"));
const action = clean(local.find((r) => r.scenario === "server-action"));
console.log("local action id", action.headers["next-action"]);
if (ids.size === 1) action.headers["next-action"] = [...ids.values()][0];
fs.writeFileSync(
  new URL("captured-next.json", import.meta.url),
  JSON.stringify([nav, action], null, 1),
);
for (const r of [nav, action]) {
  const res = await get(r.path, 1, {
    method: r.method,
    headers: r.headers,
    body: r.body && Buffer.from(r.body, "base64"),
  });
  const t = await res.text();
  console.log(
    r.scenario,
    res.status,
    res.headers.get("content-type"),
    t.length,
    res.headers.get("location") ?? "",
    res.headers.get("set-cookie")?.slice(0, 40) ?? "",
  );
}
