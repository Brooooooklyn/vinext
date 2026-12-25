#!/usr/bin/env node
// Puts the test apps on Cloudflare and Vercel, and takes them away again.
//
//   node live/hosts.mjs list                          what of this benchmark is online now
//   node live/hosts.mjs up [--vinext=<build>] [--vinextEast=<build>] [--next] [--noRegion=vinextEast]
//   node live/hosts.mjs down                          deletes all of it
//
// <build> is a folder with bundle/, assets/ and wrangler.json of a finished app (live/wrangler-config.mjs).
// The Workers run near the test API, in us-east-1, as Vercel's functions do. An app named in --noRegion
// runs where its visitor is.
// It only ever touches the names in live/state.json: up to five Workers, two buckets and one Vercel project.
// The Next.js app is built by Vercel from the GitHub repository named in state.json (`vercel.repo`).
// Tokens: CLOUDFLARE_API_TOKEN and VERCEL_TOKEN, or a proxy that adds them.
//
// To try a script without the hosts, set BENCH_LOCAL=<port>: vinext, vinextEast and next are then at that
// port and the two after it, the API at the fourth, and a deployment does nothing.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect, promisify } from "node:util";
import "./budget.mjs"; // it refuses a BENCH_LOCAL that is no port

const LIVE = import.meta.dirname;
const LOCAL = Number(process.env.BENCH_LOCAL ?? 0);
const stateFile = path.join(LIVE, "state.json");
export const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const { names, cloudflareAccount: account, vercel: team, workersSubdomain } = state;
for (const name of Object.values(names))
  if (!/^bizbench-[a-z-]+-[0-9a-f]{6}$/.test(name)) throw new Error(`Unexpected name ${name}`);

const store = (name) => `${name}-response-store`;
const bucket = (name) => `${store(name)}-cache-bodies`;
const APPS = ["vinext", "vinextEast"];
export const WORKERS = [
  ...APPS.map((app) => names[app]),
  ...APPS.map((app) => store(names[app])),
  names.api,
];
export const BUCKETS = APPS.map((app) => bucket(names[app]));
export const origin = (target) =>
  LOCAL
    ? `http://127.0.0.1:${LOCAL + ["vinext", "vinextEast", "next", "api"].indexOf(target)}`
    : target === "next"
      ? `https://${names.next}.vercel.app`
      : `https://${names[target]}.${workersSubdomain}.workers.dev`;
const BACKEND_URL = `${origin("api")}/${state.backendKey}`;
/** A text without the key, the ids of the accounts and the real names, for the screen. */
export function hide(text) {
  let shown = String(text);
  for (const [target, name] of Object.entries(names)) shown = shown.replaceAll(name, target);
  for (const value of [state.backendKey, account, workersSubdomain, ...Object.values(team ?? {})])
    if (value) shown = shown.replaceAll(value, "(hidden)");
  return shown;
}
// The error of a failed request holds the address of the app.
process.on("uncaughtException", (error) => {
  console.error(hide(inspect(error)));
  process.exit(1);
});

async function call(method, url, token, body) {
  if (LOCAL) throw new Error(`BENCH_LOCAL is set: no ${method} to a host`);
  for (let i = 0; ; i++) {
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token ?? "added-by-the-proxy"}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    // Vercel's front answers with an HTML page now and then.
    if ((res.status === 429 || res.status >= 500 || text.startsWith("<!DOCTYPE")) && i < 4) {
      await new Promise((resolve) => setTimeout(resolve, 5000 * (i + 1)));
      continue;
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json, text };
  }
}
const cloudflare = (method, url, body) =>
  call(
    method,
    `https://api.cloudflare.com/client/v4/accounts/${account}${url}`,
    process.env.CLOUDFLARE_API_TOKEN,
    body,
  );
const vercel = (method, url, body) =>
  call(
    method,
    `https://api.vercel.com${url}${url.includes("?") ? "&" : "?"}teamId=${team.orgId}`,
    process.env.VERCEL_TOKEN,
    body,
  );
const must = ({ status, json, text }, what) => {
  if (status >= 300) throw new Error(hide(`${what}: ${status} ${text}`).slice(0, 400));
  return json;
};

/** Everything of both accounts, by name: to see what is ours, and that nothing else changed. */
export async function online() {
  const [workers, buckets, project] = await Promise.all([
    cloudflare("GET", "/workers/scripts"),
    cloudflare("GET", "/r2/buckets?per_page=1000"), // 20 if not given: ours could be missing
    vercel("GET", `/v9/projects/${names.next}`),
  ]);
  if (project.status !== 404) must(project, "Vercel project");
  return {
    workers: must(workers, "Workers").result.map((w) => w.id),
    buckets: must(buckets, "buckets").result.buckets.map((b) => b.name),
    project: project.status === 404 ? null : project.json,
  };
}
export const ours = (all) => ({
  workers: all.workers.filter((name) => WORKERS.includes(name)),
  buckets: all.buckets.filter((name) => BUCKETS.includes(name)),
  project: all.project?.name ?? null,
});

const wranglerBin = process.env.WRANGLER ?? "wrangler";
/** The most that one request may use. Strangers can call an app too: it has no key. */
const MOST = { cpu_ms: 3000, subrequests: 60 };
function safe(config) {
  if (!WORKERS.includes(config.name))
    throw new Error(`Not a name of this benchmark: ${config.name}`);
  for (const [limit, most] of Object.entries(MOST))
    if (!(config.limits?.[limit] >= 1 && config.limits[limit] <= most))
      throw new Error(`The Worker needs limits.${limit} of at most ${most}`);
  // A build must not take over an address, or run by itself.
  for (const key of ["route", "routes", "triggers", "tail_consumers", "queues", "env"])
    if (config[key] !== undefined)
      throw new Error(`"${key}" is not allowed in the Wrangler settings`);
  for (const { bucket_name: name } of config.r2_buckets ?? [])
    if (!BUCKETS.includes(name)) throw new Error(`Not a bucket of this benchmark: ${name}`);
  return config;
}
/** Uploads a folder with the given Wrangler settings. The folder itself stays as it is. */
export async function deployWorker(folder, config) {
  safe(config);
  if (LOCAL) return crypto.randomUUID();
  const file = path.join(folder, `.wrangler-${config.name}-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  try {
    const { stdout, stderr } = await promisify(execFile)(wranglerBin, ["deploy", "-c", file], {
      cwd: folder,
      timeout: 180_000,
      maxBuffer: 1e7,
      env: {
        ...process.env,
        CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN ?? "added-by-the-proxy",
        CLOUDFLARE_ACCOUNT_ID: account,
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_HIDE_BANNER: "true",
        CI: "true",
        HOME: process.env.HOME ?? os.homedir(),
      },
    });
    const version = /Version ID: ([0-9a-f-]+)/.exec(stdout + stderr)?.[1];
    if (!version) throw new Error(hide(stdout + stderr).slice(-600));
    return version;
  } catch (error) {
    const output = `${error.stdout ?? ""}${error.stderr ?? ""}` || error.message;
    throw new Error(`${hide(config.name)}: ${hide(output).slice(-900)}`);
  } finally {
    fs.rmSync(file, { force: true });
  }
}
const readConfig = (folder, file = "wrangler.json") =>
  JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
/** The settings of an app for one of the two names, and with the changes of an experiment. */
export function appConfig(folder, target, change = (config) => config) {
  const config = readConfig(folder);
  config.name = names[target];
  config.vars = { ...config.vars, BACKEND_URL };
  for (const service of config.services ?? [])
    if (service.binding === "RESPONSE_STORE") service.service = store(names[target]);
  config.placement = { region: "aws:us-east-1" };
  return safe(change(config) ?? config);
}
export const deployApp = (folder, target, change) =>
  deployWorker(folder, appConfig(folder, target, change));

export async function deployApi() {
  const folder = path.join(LIVE, "backend");
  return deployWorker(folder, readConfig(folder));
}
/** The cache Worker of one app, with its bucket. `folder` holds bundle/ and wrangler.json. */
export async function deployStore(folder, target) {
  const name = names[target];
  if (LOCAL) return crypto.randomUUID();
  const made = await cloudflare("POST", "/r2/buckets", { name: bucket(name) });
  if (made.status !== 409) must(made, "bucket"); // 409: it exists
  const config = readConfig(folder);
  config.name = store(name);
  for (const b of config.r2_buckets) b.bucket_name = bucket(name);
  return deployWorker(folder, config);
}

/** Makes the Vercel project, and lets Vercel build it from the repository. */
export async function deployNext() {
  if (LOCAL) return crypto.randomUUID();
  if (!team.repo) throw new Error("state.json has no vercel.repo (owner/name)");
  let project = await vercel("GET", `/v9/projects/${names.next}`);
  if (project.status === 404)
    project = await vercel("POST", "/v11/projects", { name: names.next, framework: "nextjs" });
  const { id } = must(project, "Vercel project");
  state.vercel.projectId = id;
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  must(
    await vercel("PATCH", `/v9/projects/${id}`, { rootDirectory: "next", framework: "nextjs" }),
    "settings",
  );
  must(
    await vercel("POST", `/v10/projects/${id}/env?upsert=true`, {
      key: "BACKEND_URL",
      value: BACKEND_URL,
      type: "encrypted",
      target: ["production", "preview"],
    }),
    "BACKEND_URL",
  );
  const linked = await vercel("POST", `/v9/projects/${id}/link`, {
    type: "github",
    repo: team.repo,
  });
  const link =
    linked.status < 300
      ? linked.json.link
      : must(await vercel("GET", `/v9/projects/${id}`), "link").link;
  if (!link?.repoId)
    throw new Error(`The repository is not linked: ${hide(linked.text).slice(0, 300)}`);
  const { id: deployment } = must(
    await vercel("POST", "/v13/deployments", {
      name: names.next,
      project: id,
      target: "production",
      gitSource: { type: "github", repoId: link.repoId, ref: link.productionBranch ?? "main" },
    }),
    "deployment",
  );
  for (let i = 0; i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const { readyState, errorMessage } = must(
      await vercel("GET", `/v13/deployments/${deployment}`),
      "deployment",
    );
    if (readyState === "READY") return deployment;
    if (["ERROR", "CANCELED", "BLOCKED"].includes(readyState))
      throw new Error(`Vercel's build: ${readyState} ${errorMessage ?? ""}`);
  }
  throw new Error("Vercel's build took more than five minutes");
}

/** Deletes what is online of this benchmark, and says what is left. */
export async function down() {
  const before = await online();
  const mine = ours(before);
  // The apps first: they are bound to the stores.
  for (const name of WORKERS.filter((w) => mine.workers.includes(w)))
    must(await cloudflare("DELETE", `/workers/scripts/${name}?force=true`), `delete ${name}`);
  for (const name of mine.buckets) {
    for (let page = 0; ; page++) {
      if (page > 200) throw new Error(`${hide(name)} does not get empty`);
      const objects = must(
        await cloudflare("GET", `/r2/buckets/${name}/objects?per_page=500`),
        `list ${name}`,
      ).result;
      if (!objects?.length) break;
      for (let i = 0; i < objects.length; i += 6)
        await Promise.all(
          objects
            .slice(i, i + 6)
            .map(async ({ key }) =>
              must(
                await cloudflare(
                  "DELETE",
                  `/r2/buckets/${name}/objects/${encodeURIComponent(key)}`,
                ),
                `delete an object of ${name}`,
              ),
            ),
        );
    }
    must(await cloudflare("DELETE", `/r2/buckets/${name}`), `delete ${name}`);
  }
  if (mine.project) {
    if (before.project.name !== names.next) throw new Error("Not our Vercel project");
    must(await vercel("DELETE", `/v9/projects/${before.project.id}`), "delete the Vercel project");
  }
  const after = await online();
  const rest = ours(after);
  const others = (all) =>
    [
      ...all.workers.filter((w) => !WORKERS.includes(w)),
      ...all.buckets.filter((b) => !BUCKETS.includes(b)),
    ]
      .sort((a, b) => a.localeCompare(b))
      .join();
  return {
    deleted: mine,
    left: rest,
    clean: !rest.workers.length && !rest.buckets.length && !rest.project,
    othersChanged: others(before) !== others(after),
  };
}

if (import.meta.main) {
  const [command] = process.argv.slice(2);
  const arg = (name) =>
    process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const show = (result) => console.log(JSON.parse(hide(JSON.stringify(result))));
  if (command === "list") show(ours(await online()));
  else if (command === "down") show(await down());
  else if (command === "up") {
    const targets = APPS.filter((app) => arg(app));
    const stores = arg("store");
    await deployApi();
    const jobs = targets.map(async (target) => {
      await deployStore(stores ?? path.join(arg(target), "../response-store"), target);
      const free = arg("noRegion")?.split(",").includes(target);
      const change = (config) => {
        if (free) delete config.placement;
      };
      return [target, await deployApp(path.resolve(arg(target)), target, change)];
    });
    if (process.argv.includes("--next")) jobs.push(deployNext().then((id) => ["next", id]));
    const done = await Promise.allSettled(jobs);
    for (const d of done)
      console.log(d.status === "fulfilled" ? d.value.join(" ") : hide(d.reason.message));
    if (done.some((d) => d.status === "rejected")) process.exitCode = 1;
  } else throw new Error("hosts.mjs list|up|down");
}
