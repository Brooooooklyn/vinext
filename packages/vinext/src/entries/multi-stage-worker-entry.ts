import type { VinextMultiStageOutput } from "../server/multi-stage.js";

/**
 * Generate the Worker entry of a multi-stage output: the adapter's module, and
 * the stages the adapter wants evaluated when the isolate starts. They follow
 * the adapter, request stage first, which is the order the adapter's own
 * `import()` calls evaluate them in.
 */
export function generateMultiStageWorkerEntry({
  eagerStages,
  entry,
}: Pick<VinextMultiStageOutput, "eagerStages" | "entry">): string {
  return [
    `export { default } from ${JSON.stringify(entry)};`,
    `export * from ${JSON.stringify(entry)};`,
    ...(eagerStages ? ['import "virtual:vinext-request-stage";'] : []),
    ...(eagerStages === "all" ? ['import "virtual:vinext-response-stage";'] : []),
    "",
  ].join("\n");
}

/**
 * Generate the response stage module. With eager stages it also exports a
 * loader for the App Router's SSR bundle, which `import()` alone reaches: the
 * bundle belongs to another Vite environment.
 */
export function generateResponseStageEntry({
  eagerStages,
  entry,
  hasAppDir,
}: Pick<VinextMultiStageOutput, "eagerStages" | "entry"> & { hasAppDir: boolean }): string {
  return [
    `export * from ${JSON.stringify(entry)};`,
    ...(eagerStages && hasAppDir
      ? [
          'export function preloadRenderer() { return import.meta.viteRsc.loadModule("ssr", "index"); }',
        ]
      : []),
    "",
  ].join("\n");
}
