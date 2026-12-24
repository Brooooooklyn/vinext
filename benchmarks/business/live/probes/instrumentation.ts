/**
 * Only in the hosted Next.js copy: records what each request costs inside the function, without the
 * network between the visitor and Vercel. live/probes/probe.ts hands the records out.
 *
 * It listens to the events that Node.js publishes anyway, so the app and the framework are unchanged.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { subscribe } = await import("node:diagnostics_channel");
  const { performance } = await import("node:perf_hooks");
  const state = ((globalThis as any).__bench ??= { records: [], current: null });
  if (state.on) return;
  state.on = true;

  const cpu = () => {
    const all = process.cpuUsage();
    const main = (process as any).threadCpuUsage();
    return { all: (all.user + all.system) / 1000, main: (main.user + main.system) / 1000 };
  };
  const open = new Map<object, any>();
  const calls = new Map<object, any>();

  subscribe("http.server.request.start", ({ request, response }: any) => {
    const record = {
      path: request.url,
      id: request.headers["x-bench-id"],
      start: performance.now(),
      cpu: cpu(),
      calls: [] as any[],
      overlap: open.size > 0,
    };
    for (const other of open.values()) other.overlap = true;
    open.set(response, record);
    state.current = record;
  });
  subscribe("http.server.response.finish", ({ response }: any) => {
    const record = open.get(response);
    if (!record) return;
    open.delete(response);
    const end = cpu();
    state.records.push({
      path: record.path,
      id: record.id,
      overlap: record.overlap,
      wallMs: performance.now() - record.start,
      cpuMs: end.all - record.cpu.all,
      mainCpuMs: end.main - record.cpu.main,
      calls: record.calls.map((c: any) => [
        c.host,
        c.path,
        +(c.start - record.start).toFixed(2),
        +((c.end ?? performance.now()) - record.start).toFixed(2),
      ]),
    });
    if (state.records.length > 500) state.records.shift();
  });
  subscribe("undici:request:create", ({ request }: any) => {
    const host = new URL(String(request.origin)).hostname;
    const call = {
      host: host.startsWith("bizbench-api") ? "backend" : host,
      path: String(request.path)
        .replace(/^\/[0-9a-f]{24}/, "")
        .slice(0, 60),
      start: performance.now(),
      end: undefined as number | undefined,
    };
    calls.set(request, call);
    state.current?.calls.push(call);
  });
  const done = ({ request }: any) => {
    const call = calls.get(request);
    if (call) call.end = performance.now();
    calls.delete(request);
  };
  subscribe("undici:request:trailers", done);
  subscribe("undici:request:error", done);
}
