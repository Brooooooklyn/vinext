#!/usr/bin/env node
// Prepares the projects. Run it again after a change: it only repeats what the change affects.
//
//   node harness/setup.mjs            everything
//   node harness/setup.mjs --sync     only copy app-src and the project configs
//   node harness/setup.mjs --force    pack and install again, even if nothing changed
//
// 1. Packs vinext and its companion packages from this repository into .tgz/.
// 2. Copies app-src into the projects, and installs their exact dependencies.
// 3. Makes the projects that build the same source in another way. Each has its own output:
//
//      targets/next          next build, output: "standalone"          next-node
//      targets/next-vercel   vercel build                              next-vercel-fn
//      targets/vinext        vite build with the Cloudflare plugin     vinext-workerd
//      targets/vinext-node   vite build, output: "standalone"          vinext-node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(ROOT, "../..");
const TGZ = path.join(ROOT, ".tgz");
const TARGETS = path.join(ROOT, "targets");

/** What app-src may contain. .gitignore lists the same names below targets/. */
const SOURCES = [
  "app",
  "components",
  "instrumentation.ts",
  "lib",
  "pages",
  "proxy.ts",
  "public",
  "styles",
];

const flags = new Set(process.argv.slice(2));
for (const flag of flags) {
  if (flag !== "--sync" && flag !== "--force") {
    console.error(`Unknown option ${flag}. Usage: node harness/setup.mjs [--sync] [--force]`);
    process.exit(2);
  }
}
const force = flags.has("--force");

const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" });
const git = (...args) =>
  execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28 });
const sha256 = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
};
const readIfExists = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined);

// --- Tarballs -------------------------------------------------------------------------------

/** Tarball name: package directory. @cloudflare/workers-response-store is built first. */
const PACKAGES = {
  "vinext-types.tgz": "types",
  "workers-response-store.tgz": "workers-response-store",
  "vinext.tgz": "vinext",
  "vinext-cloudflare.tgz": "cloudflare",
};

function pack() {
  // The tree of packages/ in HEAD, plus uncommitted changes to it.
  const key = sha256(
    git("rev-parse", "HEAD:packages"),
    git("diff", "HEAD", "--", "packages"),
    git("ls-files", "--others", "--exclude-standard", "--", "packages"),
  );
  const stamp = path.join(TGZ, "packed-from.json");
  const packed = readIfExists(stamp);
  const complete = Object.keys(PACKAGES).every((name) => fs.existsSync(path.join(TGZ, name)));
  if (!force && complete && packed && JSON.parse(packed).key === key) {
    console.log("tarballs: up to date");
    return;
  }

  fs.rmSync(TGZ, { recursive: true, force: true });
  fs.mkdirSync(TGZ);
  // vinext's prepack script overwrites this tracked file with the repository's README.
  const readme = path.join(REPO, "packages/vinext/README.md");
  const original = fs.readFileSync(readme);
  try {
    for (const [name, directory] of Object.entries(PACKAGES)) {
      console.log(`tarballs: packing packages/${directory}`);
      run("pnpm", ["pack", "--out", path.join(TGZ, name)], path.join(REPO, "packages", directory));
    }
  } finally {
    fs.writeFileSync(readme, original);
  }
  const commit = git("rev-parse", "HEAD").trim();
  const dirty = git("status", "--porcelain", "--", "packages").trim() !== "";
  fs.writeFileSync(stamp, `${JSON.stringify({ key, commit, dirty }, null, 2)}\n`);
}

// --- Projects -------------------------------------------------------------------------------

/** Replaces the project's copy of app-src, so that a file deleted there is deleted here too. */
function syncSources(target) {
  const unknown = fs
    .readdirSync(path.join(ROOT, "app-src"))
    .filter((name) => !SOURCES.includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `app-src contains ${unknown.join(", ")}: add it to SOURCES in setup.mjs and to .gitignore`,
    );
  }
  for (const name of SOURCES) {
    const from = path.join(ROOT, "app-src", name);
    const to = path.join(TARGETS, target, name);
    fs.rmSync(to, { recursive: true, force: true });
    if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true });
  }
}

/** Copies tracked config files of one project to another, under the names given in `files`. */
function copyConfigs(from, to, files) {
  fs.mkdirSync(path.join(TARGETS, to), { recursive: true });
  for (const [source, name] of Object.entries(files)) {
    fs.copyFileSync(path.join(TARGETS, from, source), path.join(TARGETS, to, name));
  }
}

function install(directory) {
  const label = path.relative(ROOT, directory);
  const manifest = fs.readFileSync(path.join(directory, "package.json"), "utf8");
  const tarballs = [...manifest.matchAll(/"file:([^"]+)"/g)].map(([, file]) =>
    fs.readFileSync(path.resolve(directory, file)),
  );
  const key = sha256(manifest, ...tarballs);
  const stamp = path.join(directory, "node_modules/.bench-install");
  if (!force && readIfExists(stamp) === key) {
    console.log(`${label}: dependencies up to date`);
    return;
  }
  console.log(`${label}: installing`);
  // A new tarball keeps its name, so an old lock file would fail its integrity check.
  fs.rmSync(path.join(directory, "node_modules"), { recursive: true, force: true });
  fs.rmSync(path.join(directory, "package-lock.json"), { force: true });
  run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], directory);
  fs.writeFileSync(stamp, key);
}

/** Gives a project the installed packages of another as hard links: exactly the same files. */
function linkDependencies(from, to) {
  // `vercel build` picks the package manager by the lock file: without one it finds the monorepo's.
  fs.copyFileSync(
    path.join(TARGETS, from, "package-lock.json"),
    path.join(TARGETS, to, "package-lock.json"),
  );
  const source = path.join(TARGETS, from, "node_modules");
  const copy = path.join(TARGETS, to, "node_modules");
  const key = fs.readFileSync(path.join(source, ".bench-install"), "utf8");
  if (!force && readIfExists(path.join(copy, ".bench-install")) === key) {
    console.log(`targets/${to}: dependencies up to date`);
    return;
  }
  console.log(`targets/${to}: linking the dependencies of targets/${from}`);
  fs.rmSync(copy, { recursive: true, force: true });
  run("cp", ["-al", source, copy], ROOT);
  // Not a link, so that a later install in `from` cannot change it.
  fs.rmSync(path.join(copy, ".bench-install"));
  fs.writeFileSync(path.join(copy, ".bench-install"), key);
}

// --- Main -----------------------------------------------------------------------------------

copyConfigs("next", "next-vercel", {
  "package.json": "package.json",
  "next.config.ts": "next.config.ts",
  "tsconfig.json": "tsconfig.json",
});
// `vercel build` reads this instead of asking Vercel, so it needs no account.
fs.mkdirSync(path.join(TARGETS, "next-vercel/.vercel"), { recursive: true });
fs.writeFileSync(
  path.join(TARGETS, "next-vercel/.vercel/project.json"),
  `${JSON.stringify(
    {
      projectId: "prj_local",
      orgId: "team_local",
      settings: {
        framework: "nextjs",
        nodeVersion: "24.x",
        installCommand: "echo 'Installed by harness/setup.mjs'",
      },
    },
    null,
    2,
  )}\n`,
);
copyConfigs("vinext", "vinext-node", {
  "package.json": "package.json",
  "next.node.config.ts": "next.config.ts",
  "vite.node.config.ts": "vite.config.ts",
  "tsconfig.json": "tsconfig.json",
});

for (const target of ["next", "next-vercel", "vinext", "vinext-node"]) syncSources(target);
console.log("app-src: copied to the projects");

if (!flags.has("--sync")) {
  pack();
  install(import.meta.dirname);
  install(path.join(TARGETS, "next"));
  install(path.join(TARGETS, "vinext"));
  linkDependencies("next", "next-vercel");
  linkDependencies("vinext", "vinext-node");
}
