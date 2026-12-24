#!/usr/bin/env node
// Native CPU profile of one scenario on one target with Linux perf: C++, V8 and the kernel as well as JavaScript.
//   node harness/nativeprofile.mjs --target=vinext-workerd --scenario=landing [--secs=10] [--warm=12] [--out=stacks.json] [--perf=/path/to/perf]
// Prints CPU time per request by group and the functions with the most self time. Run as root: perf also samples the
// kernel. perf's clock is the thread's CPU time, so other programs on the machine change little.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NODE_BIN, PROJECTS, serverEnv, WORKERD, WORKERD_CONFIG } from "./targets.mjs";
import { SCENARIOS, captured } from "./scenarios.mjs";
import { cpuMs, run, sleep } from "./lib.mjs";
import { sessionCookie } from "./requests.mjs";
import { addV8Flags } from "./workerd-config.mjs";

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const target = arg("target", "vinext-workerd"),
  id = arg("scenario", "landing"),
  secs = Number(arg("secs", 10)),
  warm = Number(arg("warm", 12)),
  top = Number(arg("top", 45));
const PORT = 8600,
  HZ = 1997;
const PERF =
  arg("perf") ??
  fs
    .readdirSync("/usr/lib")
    .filter((d) => d.startsWith("linux-tools-"))
    .map((d) => `/usr/lib/${d}/perf`)
    .find(fs.existsSync);
if (!PERF) throw new Error("perf is missing: apt-get install linux-tools-generic");
const root = path.join(import.meta.dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nativeprofile-"));
const project = PROJECTS[target];
const s = SCENARIOS.find((x) => x.id === id);

let command, args;
if (target === "vinext-workerd") {
  const config = path.join(tmp, "workerd.bin");
  fs.writeFileSync(config, addV8Flags(fs.readFileSync(WORKERD_CONFIG), ["--perf-basic-prof"]));
  command = WORKERD;
  args = ["serve", "--experimental", "--binary", config, "-s", `http=127.0.0.1:${PORT}`];
} else {
  command = NODE_BIN;
  args = [
    "--perf-basic-prof",
    { "vinext-node": "dist/standalone/server.js", "next-node": ".next/standalone/server.js" }[
      target
    ],
  ];
}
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

/** First match wins. [group, pattern for the function, pattern for the file it is in] */
const GROUPS = [
  ["kernel: network and files", null, /^\[(kernel|guest|unknown)/],
  [
    "V8 garbage collection",
    /v8::internal::(.*(Scaveng|MarkCompact|Marking|Sweep|Evacuat|Heap::|Heap[A-Z]|YoungGen|NewSpace|PagedSpace|LargeObject|GCTracer|WeakObject|RememberedSet|MemoryChunk|LocalHeap|LocalAlloc|MainAllocator|Page|SemiSpace|GlobalHandles|TracedHandles|ArrayBufferSweeper|EphemeronRemembered|ExternalString|Cpp(Heap|Marking))|.*Visitor)|cppgc::|heap::base/,
    null,
  ],
  ["JavaScript, compiled", null, /perf-\d+\.map$|^\[JIT\]/],
  ["V8 built-ins (regular expressions, promises, maps ...)", /^Builtins_/, null],
  [
    "V8 runtime (strings, objects, parsing, compiling)",
    /^(v8|unibrow|simdutf|absl|icu|v8_inspector|turboshaft)|^(non-virtual thunk to )?v8::|simdutf|^icu_|^u_/,
    null,
  ],
  [
    "memory allocation (malloc, free, memcpy)",
    /tcmalloc|malloc|^(operator|new|delete|new\[\]|delete\[\]|free|calloc|realloc|_int_|cfree|mem(cpy|move|set|cmp)|__mem|__libc_free)|_mem(cpy|move|set)/i,
    null,
  ],
  ["workerd: JavaScript API glue (jsg)", /workerd::jsg/, null],
  ["workerd: streams", /workerd::api::.*(Stream|Readable|Writable|Transform|Pump|Tee)/, null],
  ["workerd: HTTP, headers and other APIs", /workerd::api/, null],
  ["workerd: requests, I/O context and server", /workerd::/, null],
  ["KJ (HTTP parser, promises, sockets)", /^(kj|capnp)::|kj::/, null],
  ["Node.js C++ and libuv", /^node::|^uv_|^uv__|llhttp|node_/, null],
  ["HTTP server (Rust, hyper)", /hyper|^_R|httparse|bytes::|tokio/, null],
  ["URL parser (ada)", /^ada::/, null],
  ["C library", null, /libc|ld-linux|vdso|libpthread|libm/],
];

/** `a::b<c>(d) const` as `a::b`, so that only the function itself decides its group. */
function withoutArguments(name) {
  const text = name.replaceAll("(anonymous namespace)", "anonymous");
  if (/^(JS|Builtins|RegExp|_R)/.test(text)) return text;
  let depth = 0;
  let result = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (c === "(" && depth === 0) break;
    else if (depth === 0) result += c;
  }
  // A template function's name can start with its return type.
  return result.trim().split(" ").at(-1);
}

try {
  const base = `http://127.0.0.1:${PORT}`;
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${base}/api/products?limit=1`).then(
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
        ...`--no-tui --output-format json --disable-compression -c ${s.conc} -z ${z}s`.split(" "),
        ...headers,
        ...(s.regex ? ["--rand-regex-url"] : []),
        url,
      ],
      { cpu: 2 },
    ).then(JSON.parse);
  await drive(warm);
  const data = path.join(tmp, "perf.data");
  const recorder = spawn(
    "taskset",
    `-c 0 ${PERF} record -e cpu-clock -F ${HZ} -g -p ${server.pid} -o ${data}`.split(" "),
    { stdio: "ignore" },
  );
  await sleep(500);
  const before = cpuMs(server.pid);
  const load = await drive(secs);
  const cpu = cpuMs(server.pid) - before;
  recorder.kill("SIGINT");
  await new Promise((resolve) => recorder.on("exit", resolve));
  const requests = Object.values(load.statusCodeDistribution).reduce((a, b) => a + b, 0);

  // One stack per sample, the innermost frame first.
  const script = execFileSync(
    PERF,
    ["script", "-i", data, "-F", "tid,comm,time,ip,sym,dso", "--no-inline"],
    { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"] },
  ).toString();
  const samples = script
    .split("\n\n")
    .map((block) =>
      block
        .split("\n")
        .slice(1)
        .filter(Boolean)
        .map((line) => {
          const m = /^\s*[0-9a-f]+ (.*) \((.*)\)$/.exec(line);
          return m
            ? { name: m[1].replace(/\+0x[0-9a-f]+$/, ""), file: path.basename(m[2]) }
            : { name: line.trim(), file: "?" };
        }),
    )
    .filter((stack) => stack.length > 0);
  const groupOf = ({ name, file }) => {
    const plain = withoutArguments(name);
    return GROUPS.find(([, fn, dso]) => (fn ? fn.test(plain) : dso.test(file)))?.[0] ?? "other";
  };
  const groups = new Map();
  const functions = new Map();
  for (const stack of samples) {
    const group = groupOf(stack[0]);
    groups.set(group, (groups.get(group) ?? 0) + 1);
    const key = `${stack[0].name.slice(0, 150)}  [${group}]`;
    functions.set(key, (functions.get(key) ?? 0) + 1);
  }
  const perRequest = cpu / requests;
  const row = (count) =>
    `${((100 * count) / samples.length).toFixed(1).padStart(5)}%  ${((1000 * perRequest * count) / samples.length).toFixed(0).padStart(6)} µs`;
  console.log(
    `${id} on ${target}: ${requests} requests, ${perRequest.toFixed(3)} ms CPU per request (perf attached), ${samples.length} samples`,
  );
  for (const [name, count] of [...groups].sort((a, b) => b[1] - a[1]))
    console.log(`${row(count)}  ${name}`);
  console.log("\nself time per request, by function");
  for (const [name, count] of [...functions].sort((a, b) => b[1] - a[1]).slice(0, top))
    console.log(`${row(count)}  ${name}`);
  const out = arg("out");
  if (out) {
    // Stacks as indexes into the list of names, the innermost frame first: the same names repeat in every sample.
    const names = new Map();
    const indexOf = (name) => names.get(name) ?? names.set(name, names.size).get(name);
    const stacks = samples.map((stack) => stack.map((frame) => indexOf(frame.name)));
    fs.writeFileSync(
      out,
      JSON.stringify({
        id,
        target,
        requests,
        msPerRequest: perRequest,
        groups: Object.fromEntries(groups),
        names: [...names.keys()],
        stacks,
      }),
    );
  }
} finally {
  server.kill("SIGKILL");
  backend.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(path.join(os.tmpdir(), `perf-${server.pid}.map`), { force: true });
}
process.exit(0);
