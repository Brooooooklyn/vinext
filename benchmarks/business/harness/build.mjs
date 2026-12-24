#!/usr/bin/env node
// Builds the targets from scratch, and records how long that took and what came out.
//
//   node harness/build.mjs                              all targets, one after the other
//   node harness/build.mjs --only=next-node             one target, or several with commas
//
// Run harness/setup.mjs first. The results go to results/build.json, where a build with --only
// replaces that target's entry and keeps the others. Build logs go to results/build-<target>.log.
//
// The app's variables (BACKEND_URL and so on) come from this process's environment, or are the
// defaults in lib/env.ts. The Worker has them compiled in, so build it again to change them.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { NODE_BIN, PROJECTS, serverEnv, TARGETS } from "./targets.mjs";
import { prepareWorkerdConfig } from "./workerd-config.mjs";

const { assemble } = createRequire(import.meta.url)("./vercel-launcher.cjs");

const ROOT = path.resolve(import.meta.dirname, "..");
const RESULTS = path.join(ROOT, "results");
const VERCEL = path.join(ROOT, "harness/node_modules/.bin/vercel");

/**
 * command   what a user would run to build
 * outputs   deleted before the build, so that every build is a cold one
 * finish    makes the output servable. Not part of the build time.
 * server    files that run on the server: what a deployment uploads as code
 * client    files that browsers download
 */
const BUILDS = {
  "vinext-workerd": {
    command: ["npx", "vite", "build"],
    outputs: [".cloudflare", ".vinext", "dist", "node_modules/.vite"],
    finish: (project) => {
      prepareWorkerdConfig(project);
    },
    server: (project) => directory(project, ".cloudflare/output/v1/workers/default/bundle"),
    client: (project) => directory(project, ".cloudflare/output/v1/workers/default/assets"),
  },
  "vinext-node": {
    command: ["npx", "vite", "build"],
    outputs: [".vinext", "dist", "node_modules/.vite"],
    finish: () => {},
    // The client files are in the standalone directory too.
    server: (project) =>
      directory(project, "dist/standalone", (file) => !file.startsWith("dist/client/")),
    client: (project) => directory(project, "dist/standalone/dist/client"),
  },
  "next-node": {
    command: ["npx", "next", "build"],
    outputs: [".next"],
    // As the Next.js documentation says for `output: "standalone"`.
    finish: (project) => {
      const standalone = path.join(project, ".next/standalone");
      copy(path.join(project, "public"), path.join(standalone, "public"));
      copy(path.join(project, ".next/static"), path.join(standalone, ".next/static"));
    },
    server: (project) =>
      directory(
        project,
        ".next/standalone",
        (file) => !file.startsWith(".next/static/") && !file.startsWith("public/"),
      ),
    client: (project) => [...directory(project, ".next/static"), ...directory(project, "public")],
  },
  "next-vercel-fn": {
    command: [VERCEL, "build", "--prod", "--yes"],
    outputs: [".next", ".vercel/output", ".vercel/launcher"],
    finish: (project) => ({ functions: functionSizes(project, assemble(project)) }),
    // Every function has its own copy of the files that it shares with others.
    server: (project) =>
      fs
        .readdirSync(path.join(project, ".vercel/launcher"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) => directory(project, `.vercel/launcher/${entry.name}`)),
    client: (project) =>
      directory(project, ".vercel/output/static", (file) => !/\.(html|json|txt)$/.test(file)),
  },
};

// --- Sizes ----------------------------------------------------------------------------------

/** All files below a directory of the project. Links count as what they point to. */
function directory(project, name, include = () => true) {
  const root = path.join(project, name);
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current)) {
      const file = path.join(current, entry);
      const stat = fs.statSync(file);
      if (stat.isDirectory()) walk(file);
      else if (include(path.relative(root, file))) files.push(file);
    }
  };
  if (fs.existsSync(root)) walk(root);
  return files;
}

const gzipped = new Map();
/** Bytes, and bytes after gzip -6 per file. */
function size(files) {
  let bytes = 0;
  let gzip = 0;
  for (const file of files) {
    const real = fs.realpathSync(file);
    if (!gzipped.has(real)) {
      const content = fs.readFileSync(real);
      gzipped.set(real, [content.length, gzipSync(content).length]);
    }
    bytes += gzipped.get(real)[0];
    gzip += gzipped.get(real)[1];
  }
  return { files: files.length, bytes, gzip };
}

const ofType = (files, pattern) => size(files.filter((file) => pattern.test(file)));

function functionSizes(project, { functions }) {
  return functions.map(({ name, directory: folder }) => ({
    name,
    ...size(directory(project, `.vercel/launcher/${folder}`)),
  }));
}

function copy(from, to) {
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true });
}

// --- Builds ---------------------------------------------------------------------------------

/** Runs a command in a project, with its output in a log file. Returns wall and CPU seconds. */
function run(id, [command, ...args], cwd, env) {
  const file = path.join(RESULTS, `build-${id}.log`);
  const log = fs.openSync(file, "w");
  // Only a shell can tell the CPU time of all the child processes.
  const script = 'TIMEFORMAT="%R %U %S"; { time "$@" >&3 2>&3; } 2>&1';
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-c", script, "build", command, ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "inherit", log],
    });
    let times = "";
    child.stdout.on("data", (chunk) => (times += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      fs.closeSync(log);
      if (code !== 0) {
        const tail = fs.readFileSync(file, "utf8").slice(-4000);
        reject(new Error(`${id}: ${command} exited with code ${code}\n${tail}\nLog: ${file}`));
        return;
      }
      const [wall, user, system] = times.trim().split(" ").map(Number);
      resolve({ wallSeconds: wall, cpuSeconds: Number((user + system).toFixed(3)) });
    });
  });
}

async function build(id) {
  const project = PROJECTS[id];
  const { command, outputs, finish, server, client } = BUILDS[id];
  if (!fs.existsSync(path.join(project, "node_modules"))) {
    throw new Error(`${project} is not set up: run node harness/setup.mjs`);
  }
  for (const output of outputs) {
    fs.rmSync(path.join(project, output), { recursive: true, force: true });
  }
  const env = serverEnv({
    // Builds use the Node.js that serves the targets.
    PATH: `${path.dirname(NODE_BIN)}${path.delimiter}${process.env.PATH}`,
    CI: "1",
  });
  console.log(`${id}: building`);
  const time = await run(id, command, project, env);
  const extra = finish(project);
  const clientFiles = client(project);
  return {
    builtAt: new Date().toISOString(),
    command: [path.basename(command[0]), ...command.slice(1)].join(" "),
    ...time,
    server: size(server(project)),
    client: {
      ...size(clientFiles),
      js: ofType(clientFiles, /\.m?js$/),
      css: ofType(clientFiles, /\.css$/),
    },
    ...extra,
  };
}

/** Pages with generateStaticParams fetch from the backend during the build. */
async function startBackend() {
  const url = process.env.BACKEND_URL ?? "http://127.0.0.1:9100";
  const healthy = () =>
    fetch(`${url}/healthz`).then(
      (response) => response.ok,
      () => false,
    );
  if (await healthy()) return () => {};
  if (process.env.BACKEND_URL) throw new Error(`${url} does not answer`);
  const child = spawn(NODE_BIN, [path.join(ROOT, "backend/server.mjs")], {
    env: serverEnv({ PORT: "9100" }),
    stdio: ["ignore", "ignore", "inherit"],
  });
  process.on("exit", () => child.kill());
  while (!(await healthy())) {
    if (child.exitCode !== null) throw new Error("The mock backend did not start");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return () => child.kill();
}

// --- Main -----------------------------------------------------------------------------------

const args = process.argv.slice(2);
const only = args.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const ids = only ? only.split(",") : TARGETS;
if (args.length > (only ? 1 : 0) || ids.some((id) => !TARGETS.includes(id))) {
  console.error(`Usage: node harness/build.mjs [--only=<target>]\nTargets: ${TARGETS.join(", ")}`);
  process.exit(2);
}

fs.mkdirSync(RESULTS, { recursive: true });
const file = path.join(RESULTS, "build.json");
const results = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const stopBackend = await startBackend();
try {
  for (const id of ids) {
    results[id] = await build(id);
    fs.writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  }
} finally {
  stopBackend();
}

const kb = ({ bytes, gzip }) => `${Math.round(bytes / 1024)} (${Math.round(gzip / 1024)})`;
console.table(
  Object.fromEntries(
    ids.map((id) => {
      const { wallSeconds, cpuSeconds, server, client } = results[id];
      return [
        id,
        {
          "wall s": wallSeconds,
          "CPU s": cpuSeconds,
          "server KB (gzip)": kb(server),
          "client JS KB (gzip)": kb(client.js),
          "client CSS KB (gzip)": kb(client.css),
        },
      ];
    }),
  ),
);
