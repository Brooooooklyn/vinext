#!/usr/bin/env node
/**
 * One measurement round over scenarios x targets.
 *
 * Every cell gets a fresh server process on CPU 1. oha/wrk run on CPU 2, the mock backend, Postgres and pgbouncer on CPU 3.
 *   1. warm-up      closed loop in windows of 3 s, until two in a row agree within 3% (--warm is the limit)
 *   2. capacity     closed loop at `conc` connections: requests/s, and CPU ms per request from /proc
 *   3. solo         one connection: the time inside the server without any queue, and its CPU time
 *   4. latency      open loop at the SAME absolute arrival rate for every target (half of the slowest target's
 *                   calibrated capacity), corrected for coordinated omission
 *
 * node bench.mjs --round=1 [--calibrate] [--scenarios=a,b] [--targets=x,y] [--out=file.jsonl] [--node=/path/to/node]
 *   --accept-encoding=gzip   lets the servers compress. Without it nothing is compressed: on Vercel and Workers the
 *                            CDN does that, not the app.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENARIOS, MIX, captured, supported } from "./scenarios.mjs";
import { NODE_BIN, startTarget, TARGETS } from "./targets.mjs";
import { cpuMs, rssMb, run, sleep, stealPct } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const flag = (k) => process.argv.includes(`--${k}`);
const OPTIONS =
  /^--(calibrate|(round|scenarios|targets|out|node|warm|solo|sat|lat|variant|env|accept-encoding)=.*)$/s;
const unknown = process.argv.slice(2).filter((a) => !OPTIONS.test(a));
if (unknown.length > 0) {
  console.error(`Unknown option: ${unknown.join(" ")}. The options are in the comment at the top.`);
  process.exit(2);
}
const CAL = flag("calibrate");
const ROUND = Number(arg("round", "0"));
const WARM = Number(arg("warm", CAL ? 6 : 18));
const SOLO = Number(arg("solo", CAL ? 0 : 4));
const SAT = Number(arg("sat", CAL ? 4 : 8));
const LAT = Number(arg("lat", 0));
const OUT = arg("out", join(root, "results", CAL ? "calibration.jsonl" : "raw.jsonl"));
const RATES = join(root, "results", "rates.json");
const PORT = 8300;
const NODE = arg("node", NODE_BIN);
const VARIANT = arg("variant", "");
const ACCEPT_ENCODING = arg("accept-encoding", "");
const EXTRA_ENV = Object.fromEntries(
  (arg("env", "") || "")
    .split(",")
    .filter(Boolean)
    .map((kv) => kv.split(/=(.*)/s).slice(0, 2)),
);
const targetIds = arg("targets", TARGETS.map((t) => t.id ?? t).join(",")).split(",");
const only = arg("scenarios", "");
const scenarios = SCENARIOS.filter((s) => !only || only.split(",").includes(s.id));
const tmp = join(root, "results", ".tmp");
mkdirSync(tmp, { recursive: true });

const DROP = new Set([
  "host",
  "content-length",
  "connection",
  "accept-encoding",
  "transfer-encoding",
]);
const { sessionCookie, webhookHeaders, uploadContentType } = await import("./requests.mjs");

/** Concrete request for a scenario and target: {method, url|regex, headers, bodyFile}. */
export async function request(s, target) {
  let { method, path, body: bodyFile, contentType } = s;
  let headers = {};
  if (s.captured) {
    const c = captured(target).find((r) => r.scenario === s.captured);
    if (!c) return null;
    method = c.method;
    path = c.path;
    headers = Object.fromEntries(
      Object.entries(c.headers ?? {}).filter(
        ([k]) => !DROP.has(k.toLowerCase()) && !k.startsWith(":"),
      ),
    );
    for (const k of Object.keys(headers))
      if (/^(origin|referer)$/i.test(k))
        headers[k] = headers[k].replace(/^https?:\/\/[^/]+/, `http://127.0.0.1:${PORT}`);
    if (c.body) {
      bodyFile = join(tmp, `${target}-${s.id}.bin`);
      writeFileSync(bodyFile, Buffer.from(c.body, "base64"));
    }
  }
  if (contentType) headers["content-type"] = contentType;
  if (s.multipart) headers["content-type"] = uploadContentType();
  if (s.webhook) Object.assign(headers, webhookHeaders());
  if (s.auth) headers.cookie = await sessionCookie();
  return { method, path, regex: !!s.regex, headers, bodyFile };
}

function ohaArgs(r, extra) {
  const a = [
    "--no-tui",
    "--output-format",
    "json",
    "--disable-compression",
    "-r",
    "0",
    "-t",
    "30s",
    "-m",
    r.method,
    ...extra,
  ];
  if (ACCEPT_ENCODING) a.push("-H", `accept-encoding: ${ACCEPT_ENCODING}`);
  for (const [k, v] of Object.entries(r.headers)) a.push("-H", `${k}: ${v}`);
  if (r.bodyFile) a.push("-D", r.bodyFile);
  // oha treats a plain dot in this pattern as literal; an escaped one breaks the host.
  if (r.regex) a.push("--rand-regex-url", `http://127.0.0.1:${PORT}${r.path}`);
  else a.push(`http://127.0.0.1:${PORT}${r.path}`);
  return a;
}

function parseOha(json) {
  const d = JSON.parse(json);
  const codes = d.statusCodeDistribution ?? {};
  const n = Object.values(codes).reduce((a, b) => a + b, 0);
  const { "aborted due to deadline": _a, ...errors } = d.errorDistribution ?? {};
  const ms = (o) =>
    Object.fromEntries(
      ["p50", "p90", "p95", "p99"].map((k) => [k, o?.[k] == null ? null : o[k] * 1e3]),
    );
  // Only expected answers count as work done: a fast error must not look like throughput.
  const ok = Object.entries(codes).reduce((a, [c, k]) => a + (/^[23]/.test(c) ? k : 0), 0);
  return {
    n: ok,
    all: n,
    rps: d.summary.requestsPerSec * (n ? ok / n : 0),
    codes,
    errors,
    bytes: d.summary.sizePerRequest,
    total: ms(d.latencyPercentiles),
    ttfb: ms(d.firstBytePercentiles),
  };
}

/** wrk Lua script that replays the weighted mix with a fixed random sequence. */
async function mixScript(target) {
  const reqs = [];
  for (const [id, w] of MIX) {
    const s = SCENARIOS.find((x) => x.id === id);
    if (!supported(s, target)) continue; // static pages come from the CDN on Vercel
    const r = await request(s, target);
    reqs.push({ w, r });
  }
  const q = (v) => JSON.stringify(v).replace(/\\u([0-9a-f]{4})/gi, "\\u{$1}");
  const lua = `math.randomseed(42)
local reqs = {}
${reqs
  .map(
    ({ w, r }) =>
      `for i=1,${w} do reqs[#reqs+1] = {${q(r.path)}, {${Object.entries(r.headers)
        .map(([k, v]) => `[${q(k)}]=${q(v)}`)
        .join(",")}}, ${r.regex}} end`,
  )
  .join("\n")}
request = function()
  local r = reqs[math.random(#reqs)]
  local p = r[1]
  if r[3] then p = p:gsub("%[1%-9%]%[0%-9%]{0,2}", tostring(math.random(1, 999))) end
  return wrk.format("GET", p, r[2])
end
done = function(s, l, r)
  io.write(string.format("JSON{\\"n\\":%d,\\"us\\":%d,\\"bytes\\":%d,\\"p50\\":%f,\\"p90\\":%f,\\"p95\\":%f,\\"p99\\":%f,\\"non2xx\\":%d,\\"sock\\":%d}\\n",
    s.requests, s.duration, s.bytes, l:percentile(50)/1000, l:percentile(90)/1000, l:percentile(95)/1000, l:percentile(99)/1000, s.errors.status, s.errors.connect+s.errors.read+s.errors.write+s.errors.timeout))
end
`;
  const f = join(tmp, `mix-${target}.lua`);
  writeFileSync(f, lua);
  return f;
}

async function wrkMix(script, conc, secs) {
  const out = await run(
    "wrk",
    [
      "-t1",
      `-c${conc}`,
      `-d${secs}s`,
      "--timeout",
      "30s",
      "-s",
      script,
      `http://127.0.0.1:${PORT}`,
    ],
    { cpu: 2 },
  );
  const j = JSON.parse(out.match(/JSON(\{.*\})/)[1]);
  const ok = j.n - j.non2xx;
  return {
    n: ok,
    all: j.n,
    rps: ok / (j.us / 1e6),
    codes: { 200: j.n - j.non2xx, ...(j.non2xx ? { non2xx: j.non2xx } : {}) },
    errors: j.sock ? { socket: j.sock } : {},
    bytes: j.bytes / j.n,
    total: { p50: j.p50, p90: j.p90, p95: j.p95, p99: j.p99 },
    ttfb: {},
  };
}

const listens = (port) =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket
      .once("connect", () => (socket.destroy(), resolve(true)))
      .once("error", () => resolve(false));
  });

async function startBackends() {
  // Another run's servers would answer for ours, and both runs would be wrong.
  for (const port of [9100, 5433, 6432, PORT])
    if (await listens(port))
      throw new Error(`Port ${port} is in use: is another benchmark running?`);
  const kids = [];
  const b = spawn(
    "taskset",
    ["-c", "3", NODE ?? process.execPath, join(root, "backend", "server.mjs")],
    {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, PORT: "9100", NODE_ENV: "production" },
    },
  );
  kids.push(b);
  for (let i = 0; ; i++) {
    if (b.exitCode !== null) throw new Error("the backend exited");
    try {
      if ((await fetch("http://127.0.0.1:9100/healthz")).ok) break;
    } catch {}
    if (i > 100) throw new Error("backend did not start");
    await sleep(50);
  }
  if (scenarios.some((s) => s.id === "orders-db"))
    await run("bash", [join(root, "backend", "pg.sh"), "start"], { env: { PIN_CPU: "3" } });
  return {
    pid: b.pid,
    stop: async () => {
      b.kill();
      if (scenarios.some((s) => s.id === "orders-db"))
        await run("bash", [join(root, "backend", "pg.sh"), "stop"]).catch(() => {});
    },
  };
}

async function cell(s, target, backend, rate) {
  const srv = await startTarget(target, { port: PORT, cpu: 1, nodeBin: NODE, env: EXTRA_ENV });
  const rec = {
    round: ROUND,
    variant: VARIANT || undefined,
    acceptEncoding: ACCEPT_ENCODING || undefined,
    scenario: s.id,
    target,
    conc: s.conc,
    at: new Date().toISOString(),
  };
  try {
    const mix = s.mixed ? await mixScript(target) : null;
    const r = s.mixed ? null : await request(s, target);
    if (!s.mixed && !r) return { ...rec, skipped: "no captured request" };
    rec.rssIdle = rssMb(srv.pid);
    const drive = (extra) => run("oha", ohaArgs(r, extra), { cpu: 2 }).then(parseOha);
    if (!s.mixed) await drive(["-c", "1", "-n", "3"]);
    rec.warm = [];
    for (let left = WARM; left > 0; left -= 3) {
      const w = s.mixed
        ? await wrkMix(mix, s.conc, 3)
        : await drive(["-c", String(s.conc), "-z", "3s", "-w"]);
      rec.warm.push(+w.rps.toFixed(1));
      const [a, z] = rec.warm.slice(-2);
      if (rec.warm.length > 3 && Math.abs(z / a - 1) < 0.03) break;
    }
    const upstream = async () =>
      (await (await fetch("http://127.0.0.1:9100/__stats")).json()).total;

    const steal0 = stealPct(),
      u0 = await upstream(),
      c0 = cpuMs(srv.pid),
      b0 = cpuMs(backend.pid),
      t0 = performance.now();
    const sat = s.mixed
      ? await wrkMix(mix, s.conc, SAT)
      : await drive(["-c", String(s.conc), "-z", `${SAT}s`, "-w"]);
    const wall = performance.now() - t0;
    const used = cpuMs(srv.pid) - c0;
    Object.assign(rec, {
      sat,
      cpuMsPerReq: used / sat.n,
      cpuUtil: used / wall,
      backendUtil: (cpuMs(backend.pid) - b0) / wall,
      steal: stealPct(steal0),
      rssLoad: rssMb(srv.pid),
      upstreamPerReq: ((await upstream()) - u0) / Math.max(1, sat.all),
    });
    // Something else used the server's CPU, or the server waited: not its capacity. api-chat waits on timers.
    if (rec.cpuUtil < 0.9 && s.id !== "api-chat")
      rec.suspect = `server CPU only ${(100 * rec.cpuUtil).toFixed(0)}% busy`;
    if (sat.all > sat.n) rec.suspect = `${sat.all - sat.n} of ${sat.all} responses failed`;
    if (SOLO && !s.mixed) {
      await sleep(200);
      const s0 = cpuMs(srv.pid),
        solo = await drive(["-c", "1", "-z", `${SOLO}s`, "-w"]);
      rec.solo = { ...solo, cpuMsPerReq: (cpuMs(srv.pid) - s0) / solo.n };
    }
    if (LAT && rate && !s.mixed) {
      await sleep(300);
      const l0 = cpuMs(srv.pid),
        lt = performance.now();
      const lat = await drive([
        "-c",
        "256",
        "-q",
        String(rate),
        "--latency-correction",
        "-z",
        `${Math.min(25, Math.max(LAT, Math.ceil(1000 / rate)))}s`,
        "-w",
      ]);
      rec.lat = {
        rate,
        ...lat,
        cpuUtil: (cpuMs(srv.pid) - l0) / (performance.now() - lt),
        cpuMsPerReq: (cpuMs(srv.pid) - l0) / lat.n,
      };
    }
  } catch (e) {
    rec.error = String(e).slice(0, 1500);
    rec.logs = String(srv.logs?.() ?? "").slice(-1500);
  } finally {
    await srv.stop();
  }
  return rec;
}

const rates = existsSync(RATES) ? JSON.parse(readFileSync(RATES, "utf8")) : {};
const backend = await startBackends();
const done = [];
try {
  let k = 0;
  for (const s of scenarios) {
    // Rotate the target order every round and scenario so drift does not favour one side.
    const ts = targetIds.filter((t) => supported(s, t));
    const off = (ROUND + k++) % ts.length;
    for (const t of [...ts.slice(off), ...ts.slice(0, off)]) {
      const rec = await cell(s, t, backend, rates[s.id]);
      appendFileSync(OUT, JSON.stringify(rec) + "\n");
      done.push(rec);
      const bad = rec.sat && Object.entries(rec.sat.codes).filter(([c]) => !/^[23]/.test(c));
      console.log(
        `${s.id.padEnd(17)} ${t.padEnd(15)} ${rec.error ? "ERROR " + rec.error.slice(0, 160) : (rec.skipped ?? `${rec.sat.rps.toFixed(0).padStart(6)} rps  ${rec.cpuMsPerReq.toFixed(2).padStart(7)} cpu-ms  util ${rec.cpuUtil.toFixed(2)}  be ${rec.backendUtil.toFixed(2)}  solo ${rec.solo ? `${rec.solo.total.p50.toFixed(1)} ms/${rec.solo.cpuMsPerReq.toFixed(1)} cpu` : "-"}  p50/p99 ${rec.lat ? rec.lat.total.p50.toFixed(1) + "/" + rec.lat.total.p99.toFixed(1) : "-"}  rss ${rec.rssLoad.toFixed(0)}${rec.suspect ? "  SUSPECT " + rec.suspect : ""}${bad?.length ? "  BAD " + JSON.stringify(bad) : ""}${Object.keys(rec.sat.errors).length ? "  ERR " + JSON.stringify(rec.sat.errors) : ""}`)}`,
      );
    }
  }
} finally {
  await backend.stop();
  rmSync(tmp, { recursive: true, force: true });
}
if (CAL) {
  for (const s of scenarios) {
    const r = done.filter((d) => d.scenario === s.id && d.sat).map((d) => d.sat.rps);
    if (r.length) rates[s.id] = Math.max(1, Math.floor(Math.min(...r) * 0.5));
  }
  writeFileSync(RATES, JSON.stringify(rates, null, 2) + "\n");
}
