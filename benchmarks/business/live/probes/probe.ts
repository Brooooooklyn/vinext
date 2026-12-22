import { backendUrl } from "./env";

/** Tells function instances apart, so that a CPU reading is only compared with one of the same instance. */
const instance = Math.random().toString(36).slice(2, 10);
const startedAt = Date.now();

/** Only in the hosted copies: the CPU time that this instance has used so far (Node.js only). */
export function readProbe() {
  const isWorkerd = navigator.userAgent === "Cloudflare-Workers";
  const cpu = isWorkerd ? null : process.cpuUsage();
  const bench = (globalThis as any).__bench;
  return {
    // What live/probes/instrumentation.ts recorded since the last reading.
    records: bench ? bench.records.splice(0) : null,
    instance,
    ageMs: Date.now() - startedAt,
    cpuMs: cpu && (cpu.user + cpu.system) / 1000,
    cpuModel: isWorkerd ? null : (process.getBuiltinModule("node:os").cpus()[0]?.model ?? null),
    region: process.env.VERCEL_REGION ?? null,
    node: isWorkerd ? null : process.version,
    memoryMb: isWorkerd ? null : Math.round(process.memoryUsage().rss / 1048576),
  };
}

/** Round trips from the app to the backend, without the backend's own delay. */
export async function pingBackend(count: number) {
  const ms: number[] = [];
  let colo: string | undefined;
  for (let i = 0; i < count; i++) {
    const start = Date.now();
    const response = await fetch(`${backendUrl()}/ping`, { cache: "no-store" });
    colo = ((await response.json()) as { colo?: string }).colo;
    ms.push(Date.now() - start);
  }
  return { ms, colo };
}
