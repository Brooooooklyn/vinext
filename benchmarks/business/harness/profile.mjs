#!/usr/bin/env node
// CPU profile of one scenario on one target, through the V8 inspector, so that Node.js and workerd are sampled alike.
//   node harness/profile.mjs --target=vinext-workerd --scenario=landing [--secs=8] [--warm=12] [--config=workerd.bin] [--dir=project]
// Writes results/profiles/<scenario>-<target>.cpuprofile (open it in Chrome DevTools) and prints self time by function.
// The inspector slows the server down: use the shares, not the totals.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NODE_BIN, PROJECTS, serverEnv, WORKERD, WORKERD_CONFIG } from "./targets.mjs";
import { SCENARIOS, captured } from "./scenarios.mjs";
import { run, sleep } from "./lib.mjs";
import { sessionCookie } from "./requests.mjs";

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const target = arg("target", "vinext-workerd"),
  id = arg("scenario", "landing"),
  secs = Number(arg("secs", 8)),
  warm = Number(arg("warm", 12));
const PORT = 8600,
  INSPECT = 9330,
  root = path.join(import.meta.dirname, "..");
const project = arg("dir", PROJECTS[target]);
const s = SCENARIOS.find((x) => x.id === id);
const entry = {
  "vinext-node": "dist/standalone/server.js",
  "next-node": ".next/standalone/server.js",
}[target];
const [command, args] =
  target === "vinext-workerd"
    ? [
        WORKERD,
        [
          "serve",
          "--experimental",
          "--binary",
          arg("config", WORKERD_CONFIG),
          "-s",
          `http=127.0.0.1:${PORT}`,
          `-i127.0.0.1:${INSPECT}`,
        ],
      ]
    : [NODE_BIN, [`--inspect=127.0.0.1:${INSPECT}`, entry]];
const backend = spawn("taskset", ["-c", "3", NODE_BIN, path.join(root, "backend/server.mjs")], {
  stdio: "ignore",
  env: { ...process.env, PORT: "9100", NODE_ENV: "production" },
});
const server = spawn("taskset", ["-c", "1", command, ...args], {
  cwd: project,
  stdio: ["ignore", "ignore", "inherit"],
  env: serverEnv({
    PORT: String(PORT),
    HOST: "127.0.0.1",
    HOSTNAME: "127.0.0.1",
    WORKERD_ISOLATE_MEMORY_MB: "128",
  }),
});
try {
  let list;
  for (let i = 0; !list?.length && i < 200; i++) {
    await sleep(100);
    list = await fetch(`http://127.0.0.1:${INSPECT}/json`)
      .then((r) => r.json())
      .catch(() => null);
  }
  const base = `http://127.0.0.1:${PORT}`;
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(base + "/api/products?limit=1").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await sleep(100);
  }
  const c = s.captured ? captured(target).find((r) => r.scenario === s.captured) : null;
  const headers = c
    ? Object.entries(c.headers)
        .filter(
          ([k]) =>
            !/^(host|content-length|connection|accept-encoding|origin|referer|:.*)$/i.test(k),
        )
        .flatMap(([k, v]) => ["-H", `${k}: ${v}`])
    : s.auth
      ? ["-H", `cookie: ${await sessionCookie()}`]
      : [];
  const url = base + (c?.path ?? s.path);
  const drive = (z) =>
    run(
      "oha",
      [
        "--no-tui",
        "--output-format",
        "json",
        "--disable-compression",
        "-c",
        String(s.conc),
        "-z",
        `${z}s`,
        ...headers,
        ...(s.regex ? ["--rand-regex-url"] : []),
        url,
      ],
      { cpu: 2 },
    ).then(JSON.parse);
  await drive(warm);
  const socket = new WebSocket(list[0].webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    socket.onopen = ok;
    socket.onerror = no;
  });
  let n = 0;
  const waiting = new Map();
  socket.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      waiting.get(d.id)?.(d);
      waiting.delete(d.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      const k = ++n;
      waiting.set(k, (d) =>
        d.error ? no(new Error(`${method}: ${d.error.message}`)) : ok(d.result),
      );
      socket.send(JSON.stringify({ id: k, method, params }));
    });
  await send("Profiler.enable");
  await send("Profiler.setSamplingInterval", { interval: 500 }).catch((e) =>
    console.log(String(e)),
  );
  await send("Profiler.start");
  const load = await drive(secs);
  const { profile } = await send("Profiler.stop");
  socket.close();
  const out = path.join(root, "results/profiles");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, `${id}-${target}.cpuprofile`), JSON.stringify(profile));
  const requests = Object.values(load.statusCodeDistribution).reduce((a, b) => a + b, 0);
  const nodes = new Map(profile.nodes.map((x) => [x.id, x])),
    self = new Map();
  let busy = 0;
  profile.samples.forEach((sample, i) => {
    const f = nodes.get(sample).callFrame,
      us = profile.timeDeltas[i];
    if (f.functionName === "(idle)") return;
    busy += us;
    const key = `${f.functionName || "(anonymous)"} ${f.url.split("/").slice(-2).join("/")}:${f.lineNumber + 1}:${f.columnNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + us);
  });
  console.log(
    `${target} ${id}: ${requests} requests, ${JSON.stringify(load.statusCodeDistribution)}, sampled busy ${(busy / 1000 / requests).toFixed(2)} ms/request`,
  );
  for (const [k, us] of [...self].sort((a, b) => b[1] - a[1]).slice(0, Number(arg("top", 45))))
    console.log(
      `${((100 * us) / busy).toFixed(1).padStart(5)}%  ${(us / requests).toFixed(0).padStart(5)} us  ${k}`,
    );
} finally {
  server.kill("SIGKILL");
  backend.kill();
}
