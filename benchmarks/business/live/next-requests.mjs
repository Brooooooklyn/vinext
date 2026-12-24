// captured-next.json without a browser: the navigation and the action that the local build of the same
// source sends, with the action id of the hosted build, which its public JavaScript contains.
import fs from "node:fs";
const state = JSON.parse(fs.readFileSync(new URL("state.json", import.meta.url)));
const origin = `https://${state.names.next}.vercel.app`;
const local = JSON.parse(
  fs.readFileSync(new URL("../harness/captured/next-node.json", import.meta.url)),
);
const headers = { "user-agent": "bizbench/1.0" };
const html = await (await fetch(`${origin}/category/shoes?page=2&sort=price`, { headers })).text();
const chunks = [...new Set([...html.matchAll(/\/_next\/static\/[^"\\ ]+?\.js/g)].map((m) => m[0]))];
const ids = new Map();
for (const c of chunks) {
  const js = await (await fetch(origin + c, { headers })).text();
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
  const res = await fetch(origin + r.path, {
    method: r.method,
    headers: { ...headers, ...r.headers },
    body: r.body && Buffer.from(r.body, "base64"),
    redirect: "manual",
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
