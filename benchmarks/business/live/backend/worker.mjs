// The mock upstream of backend/server.mjs as a Worker: the same answers and the same delays.
// Both hosted apps call this one deployment, which is placed next to aws:us-east-1 (Vercel's iad1).
// The first path segment is a key, so that nobody else can use it: BACKEND_URL ends with it.
import * as data from "../../app-src/lib/dataset.mjs";

const WIDGET_DELAY_MS = { revenue: 20, orders: 50, traffic: 100, alerts: 150 };
const answers = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @returns {{ body: string, delay: number } | undefined} */
function make(path, query) {
  let m;
  if ((m = /^\/products\/(\d+)$/.exec(path))) return of(data.getProduct(+m[1]), 15);
  if ((m = /^\/products\/(\d+)\/reviews$/.exec(path))) return of(data.getReviews(+m[1]), 20);
  if ((m = /^\/products\/(\d+)\/related$/.exec(path))) return of(data.getRelated(+m[1]), 10);
  if ((m = /^\/user\/(\d+)$/.exec(path))) return of(data.getUser(+m[1]), 5);
  if ((m = /^\/widget\/(\w+)$/.exec(path)) && m[1] in WIDGET_DELAY_MS)
    return of(data.getWidget(m[1]), WIDGET_DELAY_MS[m[1]]);
  if ((m = /^\/cms\/([\w-]+)$/.exec(path))) return of(data.getArticle(m[1]), 10);
  if ((m = /^\/category\/([\w-]+)$/.exec(path))) {
    const page = Number(query.get("page") || 1);
    return of(data.getCategoryListing(m[1], { page, sort: query.get("sort") || "featured" }), 15);
  }
  return undefined;
}
const of = (value, delay) => (value ? { body: JSON.stringify(value), delay } : undefined);

const WORDS = "Thanks for the question. The Trailblazer runs true to size. ".match(/\S+\s*/g);
/** Server-sent events of 180 bytes each, `gap` ms apart, as an AI provider sends them. */
const EVENTS = Array.from({ length: 50 }, (_, n) => {
  const make = (pad) =>
    `data: ${JSON.stringify({ n, choices: [{ delta: { content: WORDS[n % WORDS.length] } }], pad })}\n\n`;
  return new TextEncoder().encode(make("x".repeat(180 - make("").length)));
});
function chat(query) {
  const count = Math.min(Number(query.get("n")) || 50, EVENTS.length);
  const gap = Math.min(Number(query.get("gap")) || 20, 100);
  const { readable, writable } = new IdentityTransformStream();
  const writer = writable.getWriter();
  const send = async () => {
    for (const event of EVENTS.slice(0, count)) {
      await sleep(gap);
      await writer.write(event);
    }
    await writer.close();
  };
  send().catch(() => {});
  return new Response(readable, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const prefix = `/${env.KEY}`;
    if (request.method !== "GET" || !url.pathname.startsWith(`${prefix}/`))
      return new Response("Not found", { status: 404 });
    const path = url.pathname.slice(prefix.length);
    if (path === "/ping") return Response.json({ colo: request.cf?.colo });
    if (path === "/chat") return chat(url.searchParams);
    const id = path + url.search;
    let answer = answers.get(id);
    if (!answer) {
      answer = make(path, url.searchParams);
      if (!answer) return Response.json({ error: "not_found", path }, { status: 404 });
      if (answers.size < 5000) answers.set(id, answer);
    }
    await sleep(answer.delay);
    return new Response(answer.body, { headers: { "Content-Type": "application/json" } });
  },
};
