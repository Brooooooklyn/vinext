#!/usr/bin/env node
// Builds the benchmark app with another checkout of vinext, to compare a change with the normal builds.
//   node harness/variant.mjs <name> <vinext checkout, already built> [--only=vinext,vinext-node,live-vinext] [KEY=VALUE for the build ...]
// Then: BIZBENCH_TARGETS_DIR=<printed directory> node harness/bench.mjs --variant=<name> --targets=vinext-workerd ...
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { prepareWorkerdConfig } from "./workerd-config.mjs";

const [name, checkout, ...rest] = process.argv.slice(2);
const only = rest
  .find((a) => a.startsWith("--only="))
  ?.slice(7)
  .split(",") ?? ["vinext"];
const env = Object.fromEntries(
  rest.filter((a) => /^[A-Z_]+=/.test(a)).map((a) => a.split(/=(.*)/s).slice(0, 2)),
);
const targets = path.join(import.meta.dirname, "../targets");
const base = path.join(process.env.VARIANTS_DIR ?? path.join(targets, "../.variants"), name);
/** Built packages of the checkout, and where the app has them. */
const PACKAGES = {
  "packages/vinext": "vinext",
  "packages/cloudflare": "@vinext/cloudflare",
  "packages/workers-response-store": "@cloudflare/workers-response-store",
};
for (const target of only) {
  const dir = path.join(base, target);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of fs.readdirSync(path.join(targets, target))) {
    if (
      [".next", ".cloudflare", ".vinext", ".vercel", "dist", "cache", "node_modules"].includes(
        entry,
      )
    )
      continue;
    fs.cpSync(path.join(targets, target, entry), path.join(dir, entry), { recursive: true });
  }
  // Hard links: replace a package's directory, never write into its files.
  execFileSync("cp", [
    "-al",
    path.join(targets, target, "node_modules"),
    path.join(dir, "node_modules"),
  ]);
  for (const cache of [".vite", ".cache"])
    fs.rmSync(path.join(dir, "node_modules", cache), { recursive: true, force: true });
  for (const [from, to] of Object.entries(PACKAGES)) {
    // A package can be installed at the top or below another one.
    const places = execFileSync(
      "find",
      [
        path.join(dir, "node_modules"),
        "-path",
        `*/node_modules/${to}`,
        "-maxdepth",
        "6",
        "-type",
        "d",
      ],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
    for (const place of places) {
      const dist = path.join(checkout, from, "dist");
      if (!fs.existsSync(dist)) throw new Error(`${dist} is missing: build the checkout first`);
      fs.rmSync(path.join(place, "dist"), { recursive: true });
      fs.cpSync(dist, path.join(place, "dist"), { recursive: true });
      console.log(`${target}: ${path.relative(dir, place)} from ${from}`);
    }
  }
  execFileSync("npx", ["vite", "build"], {
    cwd: dir,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, ...env, NODE_ENV: "production" },
  });
  if (target === "vinext") prepareWorkerdConfig(dir);
  console.log(`${target}: built in ${dir}`);
}
console.log(base);
