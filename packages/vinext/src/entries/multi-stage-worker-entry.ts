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
