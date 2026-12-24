// The mock upstream: product, category, user, widget and CMS services behind one port.
//
//   node server.mjs            PORT (default 9100), HOST (default 127.0.0.1)
//
// Every answer is a buffer that is serialised at startup and sent after the delay of its service,
// so that the upstream costs little CPU and its latency does not depend on the load.
//
//   GET  /__stats   { total, notFound, connections, byPattern: { "GET /products/:id": n, ... } }
//   POST /__reset   sets the counters to zero
//
// The counters show whether two frameworks make the same upstream calls for the same page.
// /healthz, /__stats and /__reset are not counted.
import http from "node:http";
import * as data from "../app-src/lib/dataset.mjs";

const PORT = Number(process.env.PORT ?? 9100);
const HOST = process.env.HOST ?? "127.0.0.1";

const DELAY_MS = {
  product: 15,
  reviews: 20,
  related: 10,
  category: 15,
  user: 5,
  widget: { revenue: 20, orders: 50, traffic: 100, alerts: 150 },
  cms: 10,
};

/**
 * @typedef {{ pattern: string, count: number }} Counter
 * @typedef {{ body: Buffer, headers: string[], delay: number, counter: Counter }} Answer
 */

/** @type {Counter[]} */
const counters = [];
let notFound = 0;
let connections = 0;

function counter(/** @type {string} */ pattern) {
  const created = { pattern, count: 0 };
  counters.push(created);
  return created;
}

/** @returns {Answer} */
function answer(
  /** @type {unknown} */ value,
  /** @type {number} */ delay,
  /** @type {Counter} */ counter,
) {
  const body = Buffer.from(JSON.stringify(value));
  const headers = ["Content-Type", "application/json", "Content-Length", String(body.byteLength)];
  return { body, headers, delay, counter };
}

// --- Answers --------------------------------------------------------------------------------

/** Paths without a query string. @type {Map<string, Answer>} */
const byPath = new Map();

const productCounter = counter("GET /products/:id");
const reviewsCounter = counter("GET /products/:id/reviews");
const relatedCounter = counter("GET /products/:id/related");
for (let id = 1; id <= data.PRODUCT_COUNT; id++) {
  byPath.set(`/products/${id}`, answer(data.getProduct(id), DELAY_MS.product, productCounter));
  byPath.set(
    `/products/${id}/reviews`,
    answer(data.getReviews(id), DELAY_MS.reviews, reviewsCounter),
  );
  byPath.set(
    `/products/${id}/related`,
    answer(data.getRelated(id), DELAY_MS.related, relatedCounter),
  );
}

const userCounter = counter("GET /user/:id");
for (let id = 1; id <= data.USER_COUNT; id++) {
  byPath.set(`/user/${id}`, answer(data.getUser(id), DELAY_MS.user, userCounter));
}

for (const name of data.WIDGET_NAMES) {
  const widget = answer(
    data.getWidget(name),
    DELAY_MS.widget[name],
    counter(`GET /widget/${name}`),
  );
  byPath.set(`/widget/${name}`, widget);
}

/** `${slug} ${sort} ${page}` for every page that exists. @type {Map<string, Answer>} */
const listings = new Map();
const categoryCounter = counter("GET /category/:slug");
for (const slug of data.CATEGORY_SLUGS) {
  for (const sort of data.LISTING_SORTS) {
    let page = 1;
    let pageCount = 1;
    do {
      const listing = data.getCategoryListing(slug, { page, sort });
      if (!listing) throw new Error(`No category ${slug}`);
      listings.set(`${slug} ${sort} ${page}`, answer(listing, DELAY_MS.category, categoryCounter));
      pageCount = listing.pageCount;
    } while (++page <= pageCount);
  }
}

/** Articles exist for every slug, so they are made on first use. @type {Map<string, Answer>} */
const articles = new Map();
const cmsCounter = counter("GET /cms/:slug");
const article = (/** @type {string} */ slug) => {
  let found = articles.get(slug);
  if (!found) {
    found = answer(data.getArticle(slug), DELAY_MS.cms, cmsCounter);
    articles.set(slug, found);
  }
  return found;
};
article("hello-world");

/** @returns {Answer | undefined} */
function findAnswer(/** @type {string} */ url) {
  const question = url.indexOf("?");
  const path = question < 0 ? url : url.slice(0, question);
  const known = byPath.get(path);
  if (known) return known;
  if (path.startsWith("/category/")) {
    const slug = path.slice("/category/".length);
    const query = new URLSearchParams(question < 0 ? "" : url.slice(question));
    const sort = query.get("sort") || "featured";
    const page = query.get("page") || "1";
    const exact = listings.get(`${slug} ${sort} ${page}`);
    if (exact) return exact;
    // An unknown sort or a page out of range: the dataset chooses the nearest listing.
    const nearest = data.getCategoryListing(slug, { page: Number(page), sort });
    return nearest && listings.get(`${slug} ${nearest.sort} ${nearest.page}`);
  }
  if (path.startsWith("/cms/") && /^[\w-]+$/.test(path.slice("/cms/".length))) {
    return article(path.slice("/cms/".length));
  }
  return undefined;
}

// --- Server ---------------------------------------------------------------------------------

/** Timer callback: it takes its arguments from setTimeout, so a request allocates no closure. */
function send(
  /** @type {http.ServerResponse} */ response,
  /** @type {Answer} */ { headers, body },
) {
  response.writeHead(200, headers);
  response.end(body);
}

function sendJson(
  /** @type {http.ServerResponse} */ response,
  /** @type {unknown} */ value,
  status = 200,
) {
  const body = JSON.stringify(value);
  response.writeHead(status, [
    "Content-Type",
    "application/json",
    "Content-Length",
    String(Buffer.byteLength(body)),
  ]);
  response.end(body);
}

/** Requests about the server itself. Returns whether `request` was one. */
function handleControl(
  /** @type {http.IncomingMessage} */ request,
  /** @type {http.ServerResponse} */ response,
) {
  if (request.url === "/healthz") {
    sendJson(response, { ok: true });
  } else if (request.url === "/__stats") {
    const used = counters.filter(({ count }) => count > 0);
    sendJson(response, {
      total: used.reduce((sum, { count }) => sum + count, 0),
      notFound,
      connections,
      byPattern: Object.fromEntries(used.map(({ pattern, count }) => [pattern, count])),
    });
  } else if (request.url === "/__reset" && request.method === "POST") {
    for (const each of counters) each.count = 0;
    notFound = 0;
    connections = 0;
    sendJson(response, { ok: true });
  } else {
    return false;
  }
  return true;
}

const server = http.createServer((request, response) => {
  const url = request.url ?? "/";
  // Everything is GET except /__reset, so there is no body to read.
  const found = request.method === "GET" ? findAnswer(url) : undefined;
  if (found) {
    found.counter.count++;
    // Node keeps one list per duration, so starting a timer takes constant time.
    setTimeout(send, found.delay, response, found);
  } else if (!handleControl(request, response)) {
    notFound++;
    sendJson(response, { error: "not_found", path: url }, 404);
  }
});
server.on("connection", () => connections++);
// Clients keep idle connections for less time than this, so they never reuse a closed one.
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
server.requestTimeout = 0;

server.listen(PORT, HOST, () => {
  const mb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  console.log(
    `backend: http://${HOST}:${PORT}, ${byPath.size + listings.size} answers, ${mb} MB, ready in ${Math.round(performance.now())} ms`,
  );
});

for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
