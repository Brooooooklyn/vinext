#!/usr/bin/env node
// Writes a Wrangler config for each Worker of the finished build (.cloudflare/output), unchanged:
// the same files and settings that `cf deploy --prebuilt` would upload.
//   node live/wrangler-config.mjs [output directory of the configs]
import fs from "node:fs";
import path from "node:path";

const project = path.resolve(import.meta.dirname, "../targets/live-vinext");
const root = path.join(project, ".cloudflare/output/v1/workers");
const LIMITS = { cpu_ms: 3000, subrequests: 60 };
for (const worker of fs.readdirSync(root)) {
  const dir = path.join(root, worker);
  const c = JSON.parse(fs.readFileSync(path.join(dir, "worker.config.json"), "utf8"));
  const out = {
    name: c.name,
    main: `bundle/${c.manifest.mainModule}`,
    compatibility_date: c.compatibilityDate,
    compatibility_flags: c.compatibilityFlags ?? [],
    no_bundle: true,
    find_additional_modules: true,
    base_dir: "bundle",
    rules: [
      { type: "ESModule", globs: ["**/*.js", "**/*.mjs"] },
      { type: "CompiledWasm", globs: ["**/*.wasm"] },
    ],
    workers_dev: c.workersDev ?? true,
    preview_urls: false,
    cache: c.cache,
    limits: LIMITS,
    observability: {
      enabled: true,
      head_sampling_rate: 1,
      traces: { enabled: true, head_sampling_rate: 1 },
    },
  };
  if (c.placement) out.placement = c.placement;
  if (c.exports) out.exports = c.exports;
  for (const [binding, b] of Object.entries(c.env ?? {})) {
    if (b.type === "text") (out.vars ??= {})[binding] = b.value;
    else if (b.type === "assets")
      out.assets = {
        directory: "assets",
        binding,
        html_handling: c.assets.htmlHandling,
        not_found_handling: c.assets.notFoundHandling,
        run_worker_first: c.assets.runWorkerFirst,
      };
    else if (b.type === "worker")
      (out.services ??= []).push({ binding, service: b.worker, entrypoint: b.exportName });
    else if (b.type === "version-metadata") out.version_metadata = { binding };
    else if (b.type === "r2") (out.r2_buckets ??= []).push({ binding, bucket_name: b.name });
    else if (b.type === "durable-object")
      (out.durable_objects ??= { bindings: [] }).bindings.push({
        name: binding,
        class_name: b.exportName,
      });
    else throw new Error(`Unknown binding type ${b.type}`);
  }
  fs.writeFileSync(path.join(dir, "wrangler.json"), JSON.stringify(out, null, 2));
  console.log(path.join(dir, "wrangler.json"));
}
