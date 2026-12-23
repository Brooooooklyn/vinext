// The four servers under test, and how to start them. Each is one process on one CPU.
//
//   const server = await startTarget("next-node", { port: 8300 });
//   ... server.pid is the server itself, not a wrapper ...
//   await server.stop();
//
// harness/build.mjs makes the build outputs that these commands serve.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const HARNESS = import.meta.dirname;
/** BIZBENCH_TARGETS_DIR points to a copy of targets/ with other builds, to compare a change of vinext. */
const TARGETS_DIR = process.env.BIZBENCH_TARGETS_DIR ?? path.resolve(HARNESS, "../targets");
/** The recorded requests, which belong to one build of each target. */
export const CAPTURED_DIR = process.env.BIZBENCH_TARGETS_DIR
  ? path.join(TARGETS_DIR, "captured")
  : path.join(HARNESS, "captured");

/** Node.js 26: what Vercel gives a new project, and the version of the hosted app. */
export const NODE_BIN = "/opt/nodes/node-v26.15.1-linux-x64/bin/node";
/** BIZBENCH_WORKERD is another workerd binary, to compare a change of workerd. */
export const WORKERD =
  process.env.BIZBENCH_WORKERD ?? path.join(HARNESS, "node_modules/workerd/bin/workerd");
/** The config that harness/workerd-config.mjs makes from the build output. */
export const WORKERD_CONFIG = path.join(TARGETS_DIR, "vinext/.cloudflare/workerd.bin");

export const TARGETS = ["vinext-workerd", "vinext-node", "next-node", "next-vercel-fn"];

/** The project directory of each target. */
export const PROJECTS = {
  "vinext-workerd": path.join(TARGETS_DIR, "vinext"),
  "vinext-node": path.join(TARGETS_DIR, "vinext-node"),
  "next-node": path.join(TARGETS_DIR, "next"),
  "next-vercel-fn": path.join(TARGETS_DIR, "next-vercel"),
};

/** The app's own variables. Those that are not set here have their defaults in lib/env.ts. */
export const APP_VARIABLES = ["BACKEND_URL", "DATABASE_URL", "JWT_SECRET", "WEBHOOK_SECRET"];

/**
 * The environment of every server: only what is listed here. The caller's NODE_OPTIONS,
 * NODE_EXTRA_CA_CERTS or proxy settings would slow down or change the Node.js servers, but not
 * workerd.
 */
export function serverEnv(env = {}) {
  const result = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    VERCEL_TELEMETRY_DISABLED: "1",
  };
  for (const name of APP_VARIABLES) if (process.env[name]) result[name] = process.env[name];
  return { ...result, ...env };
}

/** Command, working directory and extra environment. `output` is a file that the build makes. */
const COMMANDS = {
  // One thread runs JavaScript, as in production: never add --multithreaded.
  "vinext-workerd": ({ port }) => ({
    command: WORKERD,
    args: ["serve", "--experimental", "--binary", WORKERD_CONFIG, "-s", `http=127.0.0.1:${port}`],
    env: { WORKERD_ISOLATE_MEMORY_MB: "128" },
    output: WORKERD_CONFIG,
  }),
  "vinext-node": ({ port, nodeBin, project }) => ({
    command: nodeBin,
    args: ["dist/standalone/server.js"],
    env: { PORT: String(port), HOST: "127.0.0.1" },
    output: path.join(project, "dist/standalone/server.js"),
  }),
  "next-node": ({ port, nodeBin, project }) => ({
    command: nodeBin,
    args: [".next/standalone/server.js"],
    env: { PORT: String(port), HOSTNAME: "127.0.0.1" },
    output: path.join(project, ".next/standalone/server.js"),
  }),
  "next-vercel-fn": ({ port, nodeBin, project }) => ({
    command: nodeBin,
    args: [path.join(HARNESS, "vercel-launcher.cjs"), project],
    env: { PORT: String(port), HOSTNAME: "127.0.0.1" },
    output: path.join(project, ".vercel/output/config.json"),
  }),
};

const LOG_LIMIT = 256 * 1024;
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;

/** Servers that run now. They do not outlive this process. */
const running = new Set();
process.on("exit", () => {
  for (const child of running) child.kill("SIGKILL");
});

/**
 * Starts a target's server on one CPU (or a taskset list), and waits until its port accepts
 * connections.
 *
 *   env      added to the server's environment. The app's variables are compiled into the Worker,
 *            so for vinext-workerd set them when you build.
 *   nodeBin  the Node.js that runs the target, if it is a Node.js target.
 *   noWait   returns right after the spawn, to measure the start itself.
 *
 * Returns { pid, port, stop(), logs(), startedAt }. startedAt is performance.now() at the spawn.
 */
export async function startTarget(
  id,
  { port, cpu = 1, env = {}, nodeBin = NODE_BIN, noWait = false } = {},
) {
  if (!TARGETS.includes(id)) {
    throw new Error(`Unknown target ${id}. The targets are ${TARGETS.join(", ")}`);
  }
  if (!Number.isInteger(port)) throw new Error("startTarget needs a port");
  if (id === "vinext-workerd") {
    const fixed = APP_VARIABLES.filter((name) => name in env);
    if (fixed.length > 0) {
      throw new Error(`${fixed.join(", ")} is compiled into the Worker: set it for build.mjs`);
    }
  }

  const project = PROJECTS[id];
  const target = COMMANDS[id]({ port, nodeBin, project });
  if (!fs.existsSync(target.output)) {
    throw new Error(`${target.output} is missing: run node harness/build.mjs --only=${id}`);
  }
  // Otherwise the wait below would find the other server, and the measurement would be of that.
  if (!noWait && (await accepts(port))) throw new Error(`Port ${port} is already in use`);

  // Next.js writes ISR pages and cached fetches into its build. Without this, a "new" server would
  // start with the cache of the last one, as no other target does.
  if (id === "next-node") {
    for (const name of ["server/route-cache", "cache"])
      fs.rmSync(path.join(project, ".next/standalone/.next", name), {
        recursive: true,
        force: true,
      });
  }

  const startedAt = performance.now();
  // taskset replaces itself with the command, so the pid is the server's.
  const child = spawn("taskset", ["-c", String(cpu), target.command, ...target.args], {
    cwd: project,
    env: serverEnv({ ...target.env, ...env }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const append = (chunk) => (log = (log + chunk).slice(-LOG_LIMIT));
  child.stdout.setEncoding("utf8").on("data", append);
  child.stderr.setEncoding("utf8").on("data", append);

  running.add(child);
  /** @type {string | undefined} */
  let exit;
  const exited = new Promise((resolve) => {
    const done = (reason) => {
      exit ??= reason;
      running.delete(child);
      resolve();
    };
    child.on("error", (error) => done(`failed to start: ${error.message}`));
    child.on("exit", (code, signal) => done(`exited with ${signal ?? `code ${code}`}`));
  });

  const stop = async () => {
    if (!exit) child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  };

  if (!noWait) {
    while (!(await accepts(port))) {
      const late = performance.now() - startedAt > START_TIMEOUT_MS;
      if (exit || late) {
        const reason = exit ?? "did not open its port";
        await stop();
        throw new Error(`${id} ${reason}\n${log}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // Two servers can race for the port: the one that answers must be this one.
    if (exit) throw new Error(`${id} ${exit}\n${log}`);
  }
  return { pid: child.pid, port, stop, logs: () => log, startedAt };
}

/** Whether something listens on the port. */
function accepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => done(true)).once("error", () => done(false));
  });
}
