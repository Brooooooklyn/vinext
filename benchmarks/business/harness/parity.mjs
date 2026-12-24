#!/usr/bin/env node
// Checks that the targets do the same work: sends every scenario's request to every target, and
// compares the answer with the one of next-node.
//
//   node harness/parity.mjs [--targets=next-node,...] [--scenarios=listing,...]
//
// Run harness/capture.mjs first. Every cell has a list of checks, each with what the target gave
// and what was expected. A difference that is known has its reason in KNOWN, below. Writes
// results/parity.json, and exits with 1 if a difference has no reason.
//
// Compared, as far as it applies: the status, the content type, the visible text and the title of
// the HTML, JSON (without the values that change with every request to next-node itself), the
// redirect's location, cookies, when the parts of a stream arrive, the size of an image, the
// products in an RSC payload, and the calls to the mock backend per request on a warm server.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { launchBrowser, startBackends } from "./browser.mjs";
import { median, sleep } from "./lib.mjs";
import { sessionCookie, uploadContentType, webhookHeaders } from "./requests.mjs";
import { captured, SCENARIOS, STATIC_ON_CDN } from "./scenarios.mjs";
import { startTarget, TARGETS } from "./targets.mjs";

const PORT = 8700;
const REFERENCE = "next-node";
const WARM_REQUESTS = 5;
const REQUESTS = 5;
const RESULT = path.resolve(import.meta.dirname, "../results/parity.json");

/** Scenarios whose path is a pattern: one path of the pattern. */
const PATHS = {
  "isr-churn": "/isr-hot/products/7",
  "product-ssr": "/products/42",
  "product-cached": "/cached/products/42",
  "pages-ssr": "/legacy/products/42",
};

/** `${scenario} ${target} ${check}` or with * as the target: why the difference is accepted. */
const ACTION_RERENDER =
  "vinext bug: the re-render after a Server Action does not deduplicate fetches. generateMetadata and the page load the same listing, which is one call on a GET, but two calls, at about the same time, here. packages/vinext/src/server/app-server-action-execution.ts builds the page element without runWithFetchDedupe, which app-page-dispatch.ts has around a page render. /products/42 shows the same: 3 calls for a GET, 4 after an action.";
const KNOWN = {
  "server-action vinext-workerd upstream calls": ACTION_RERENDER,
  "server-action vinext-node upstream calls": ACTION_RERENDER,
  "api-login next-vercel-fn cookies":
    "The cookie has the Secure attribute. In minimal mode Next.js takes the scheme of the request URL to be https whatever x-forwarded-proto says (attachRequestMeta in next-server.js), which is right on Vercel.",
};

/** What is no difference in the answer, but limits what the numbers of a cell mean. */
const NOTES = {
  "og-image vinext-node":
    "@vercel/og encodes with the native sharp library here, and with resvg as WebAssembly on the other targets.",
};

// --- Requests -------------------------------------------------------------------------------

const option = (name) =>
  process.argv
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3)
    .split(",");

async function requestOf(scenario, target) {
  if (scenario.captured) {
    const found = captured(target).find((entry) => entry.scenario === scenario.captured);
    if (!found) throw new Error(`No captured ${scenario.id}: run node harness/capture.mjs`);
    const { "accept-encoding": _, ...headers } = found.headers;
    for (const name of ["origin", "referer"]) {
      if (headers[name])
        headers[name] = headers[name].replace(/^http:\/\/[^/]+/, `http://127.0.0.1:${PORT}`);
    }
    const body = found.body && Buffer.from(found.body, "base64");
    return { method: found.method, path: found.path, headers, body };
  }
  const headers = {};
  if (scenario.contentType) headers["content-type"] = scenario.contentType;
  if (scenario.multipart) headers["content-type"] = uploadContentType();
  if (scenario.webhook) Object.assign(headers, webhookHeaders());
  if (scenario.auth) headers.cookie = await sessionCookie();
  return {
    method: scenario.method,
    path: PATHS[scenario.id] ?? scenario.path,
    headers,
    body: scenario.body && fs.readFileSync(scenario.body),
  };
}

/** Sends a request, and records when each piece of the body arrived. */
function send({ method, path, headers, body }) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const length = body ? { "content-length": body.length } : {};
    const request = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        method,
        path,
        headers: { ...headers, ...length },
        agent: false,
      },
      (response) => {
        const chunks = [];
        const arrivals = [];
        response.on("data", (chunk) => {
          chunks.push(chunk);
          arrivals.push(performance.now() - start);
        });
        response.on("error", reject);
        response.on("end", () => {
          const { statusCode: status, headers } = response;
          resolve({ status, headers, body: Buffer.concat(chunks), chunks, arrivals });
        });
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

// --- What an answer contains ----------------------------------------------------------------

/**
 * The title, and the visible text of the body. Chromium parses the HTML without running scripts, so
 * this first puts streamed parts in their places, as React's inline scripts do.
 */
async function readHtml(tab, html) {
  await tab.setContent(html, { waitUntil: "domcontentloaded" });
  return tab.evaluate(() => {
    const scripts = [...document.querySelectorAll("script")]
      .map((script) => script.textContent)
      .join("\n");
    const take = (id) => {
      const part = document.getElementById(id);
      part.remove();
      return [...part.childNodes];
    };
    for (const [, id, part] of scripts.matchAll(/\$RS\("([^"]+)","([^"]+)"\)/g)) {
      document.getElementById(part).replaceWith(...take(id));
    }
    for (const [, id, part] of scripts.matchAll(/\$R[CR]\("([^"]+)","([^"]+)"/g)) {
      const start = document.getElementById(id);
      for (let depth = 0, node = start.nextSibling; node;) {
        const next = node.nextSibling;
        if (node.nodeType === Node.COMMENT_NODE) {
          if (node.data === "/$" && depth-- === 0) break;
          if (/^\$[?!~]?$/.test(node.data)) depth++;
        }
        node.remove();
        node = next;
      }
      start.replaceWith(...take(part));
    }
    // Metadata of a dynamic page may be streamed into the body.
    const titles = [...document.querySelectorAll("title")].filter((title) => !title.closest("svg"));
    const title = titles.map((element) => element.textContent).join(" | ");
    for (const element of [
      ...titles,
      ...document.querySelectorAll("script, style, noscript, template"),
    ]) {
      element.remove();
    }
    const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    // Without the space between elements, and without the comments between adjacent texts.
    document.body.normalize();
    const parts = [];
    while (text.nextNode()) parts.push(text.currentNode.data);
    return { title, text: parts.join("").replace(/\s+/g, " ").trim() };
  });
}

const unique = (values) => [...new Set(values)].join(" ");

/** The products of an RSC payload, in their order. */
function readRsc(body) {
  const text = body.toString();
  return {
    skus: unique([...text.matchAll(/[A-Z]{3}-\d{5}/g)].map(([sku]) => sku)),
    summary: /250 products|250,/.test(text),
  };
}

const JSON_TYPE = /^application\/json/;
const EVENT_STREAM = /^text\/event-stream/;

/** The events' JSON, or the body's. */
function readJson({ headers, body }) {
  const text = body.toString();
  if (EVENT_STREAM.test(headers["content-type"])) {
    const events = text
      .split("\n\n")
      .filter(Boolean)
      .map((event) => event.replace(/^data: /, ""));
    return events.map((event) => (event === "[DONE]" ? event : JSON.parse(event)));
  }
  return JSON.parse(text);
}

/** Every value of a JSON document by its path. */
function flatten(value, prefix = "", result = new Map()) {
  if (value !== null && typeof value === "object") {
    result.set(
      prefix,
      Array.isArray(value) ? `array of ${value.length}` : Object.keys(value).join(","),
    );
    for (const [key, child] of Object.entries(value)) flatten(child, `${prefix}/${key}`, result);
  } else {
    result.set(prefix, value);
  }
  return result;
}

const differingPaths = (a, b) => {
  const [left, right] = [flatten(a), flatten(b)];
  return [...new Set([...left.keys(), ...right.keys()])].filter(
    (key) => left.get(key) !== right.get(key),
  );
};

function readPng(body) {
  if (body.readUInt32BE(0) !== 0x89504e47) return "not a PNG";
  return `${body.readUInt32BE(16)}x${body.readUInt32BE(20)}`;
}

/** Cookies with the values that do not depend on the time. */
const readCookies = ({ headers }) =>
  (headers["set-cookie"] ?? [])
    .map((cookie) =>
      cookie
        .replace(/^session=[^;]+/, "session=<token>")
        .replace(/expires=[^;]+/i, "Expires=<date>")
        .split(/;\s*/)
        .map((part, index) => (index === 0 ? part : part.toLowerCase()))
        .sort((a, b) => (a.includes("=<token>") ? -1 : a.localeCompare(b)))
        .join("; "),
    )
    .sort();

/** Both names of JavaScript are in use; RFC 9239 made application/javascript an alias. */
const normaliseType = (type) =>
  (type ?? "none")
    .toLowerCase()
    .replace(/;\s*/g, "; ")
    .replace("application/javascript", "text/javascript");
/** Without the origin, and without the random id of a new order. */
const normaliseLocation = (location) =>
  location
    .replace(/^http:\/\/(127\.0\.0\.1|localhost):\d+/, "")
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/, "<uuid>");
const ms = (value) => Number(value.toFixed(1));

/** When the piece with a string arrived, for each string. Undefined if it is missing. */
function arrivalsOf({ chunks, arrivals }, markers) {
  let text = "";
  const found = {};
  chunks.forEach((chunk, index) => {
    text += chunk.toString("latin1");
    for (const marker of markers) if (text.includes(marker)) found[marker] ??= arrivals[index];
  });
  return found;
}

const WIDGETS = { revenue: 20, orders: 50, traffic: 100, alerts: 150 };

/** Medians over several answers, in ms since the request. */
function dashboardTiming(answers) {
  const names = Object.keys(WIDGETS);
  const all = answers.map((answer) =>
    arrivalsOf(
      answer,
      names.map((name) => `"widget-${name}"`),
    ),
  );
  return {
    firstByte: ms(median(answers.map(({ arrivals }) => arrivals[0]))),
    ...Object.fromEntries(
      names.map((name) => [
        name,
        ms(median(all.map((found) => found[`"widget-${name}"`] ?? Infinity))),
      ]),
    ),
  };
}

function chatTiming({ chunks, arrivals }) {
  const times = [];
  chunks.forEach((chunk, index) => {
    for (const _ of chunk.toString().matchAll(/^data: \{/gm)) times.push(arrivals[index]);
  });
  const gaps = times.slice(1).map((time, index) => time - times[index]);
  return {
    events: times.length,
    firstEvent: ms(times[0]),
    lastEvent: ms(times.at(-1)),
    medianGap: ms(median(gaps)),
    maxGap: ms(Math.max(...gaps)),
    bodyChunks: chunks.length,
  };
}

// --- Cells ----------------------------------------------------------------------------------

/** Sends the requests of a cell, on a server that has answered some before. */
async function measure(scenario, target, backend) {
  const request = await requestOf(scenario, target);
  // Of a page that is revalidated every second, each request finds a stale copy.
  const between = scenario.id === "isr-churn" ? () => sleep(1300) : async () => {};
  for (let index = 0; index < WARM_REQUESTS; index++) await send(request);
  await between();
  await backend.reset();
  const answers = [];
  for (let index = 0; index < REQUESTS; index++) {
    answers.push(await send(request));
    await between();
  }
  const { total, byPattern } = await backend.stats();
  const calls = Object.fromEntries(
    Object.entries(byPattern)
      .filter(([, count]) => count > 0)
      .map(([pattern, count]) => [pattern, count / REQUESTS]),
  );
  return { request, answers, upstream: { total: total / REQUESTS, calls } };
}

async function describe(tab, scenario, { request, answers, upstream }) {
  const answer = answers.at(-1);
  const { status, headers, body, arrivals } = answer;
  const type = normaliseType(headers["content-type"]);
  const facts = {
    request: `${request.method} ${request.path}`,
    statuses: unique(answers.map((each) => each.status)),
    status,
    contentType: type,
    bytes: body.length,
    upstream,
    headers: Object.fromEntries(
      ["cache-control", "x-nextjs-cache", "x-vinext-cache", "content-encoding", "vary"]
        .filter((name) => headers[name] !== undefined)
        .map((name) => [name, headers[name]]),
    ),
    cookies: readCookies(answer),
  };
  const content = {};
  if (headers.location) facts.location = normaliseLocation(headers.location);
  if (status >= 300 && status < 400) return { facts, content };
  if (type.startsWith("text/html")) Object.assign(content, await readHtml(tab, body.toString()));
  else if (JSON_TYPE.test(type) || EVENT_STREAM.test(type)) {
    content.json = readJson(answer);
    // The values that change with every request.
    content.volatile = differingPaths(readJson(answers[0]), content.json);
  } else if (type.startsWith("text/x-component")) Object.assign(facts, { rsc: readRsc(body) });
  else if (type.startsWith("image/")) facts.image = readPng(body);
  if (content.text !== undefined) facts.textCharacters = content.text.length;
  if (scenario.id === "server-action") {
    facts.result = body.toString().match(/\{"ok":(true|false),("count"|"message"):[^}]*\}/)?.[0];
  }
  if (scenario.id === "api-csv") {
    facts.sha256 = createHash("sha256").update(body).digest("hex");
    facts.timing = {
      firstByte: ms(arrivals[0]),
      end: ms(arrivals.at(-1)),
      bodyChunks: arrivals.length,
    };
  }
  if (scenario.id === "dashboard") facts.timing = dashboardTiming(answers);
  if (scenario.id === "api-chat") facts.timing = chatTiming(answer);
  return { facts, content };
}

/** The checks of a cell: name, whether it passed, and what was there and what was expected. */
function compare(scenario, { facts, content }, reference) {
  const checks = {};
  const equal = (name, actual, expected) => {
    const [a, b] = [actual, expected].map((value) =>
      typeof value === "string" ? value : JSON.stringify(value),
    );
    checks[name] =
      a === b ? { ok: true } : { ok: false, ...firstDifference(a ?? "nothing", b ?? "nothing") };
  };
  const holds = (name, ok, actual) => (checks[name] = ok ? { ok } : { ok, actual });
  const other = reference.facts;

  equal("status", facts.statuses, other.statuses);
  holds("success", facts.status < 400, facts.status);
  equal("content type", facts.contentType, other.contentType);
  equal("cookies", facts.cookies, other.cookies);
  equal("upstream calls", facts.upstream.calls, other.upstream.calls);
  if (other.location) equal("location", facts.location, other.location);
  if (reference.content.text !== undefined) {
    equal("text", content.text, reference.content.text);
    equal("title", content.title, reference.content.title);
    holds("has text", content.text?.length > 500, content.text);
  }
  if (reference.content.json !== undefined) {
    const { volatile } = reference.content;
    const paths =
      content.json === undefined ? ["/"] : differingPaths(content.json, reference.content.json);
    const different = paths.filter((each) => !volatile.includes(each));
    holds("JSON", different.length === 0, different.slice(0, 10));
    if (volatile.length > 0)
      facts.maskedJson = volatile.length > 5 ? [...volatile.slice(0, 5), "..."] : volatile;
  }
  if (other.rsc) equal("products in RSC payload", facts.rsc, other.rsc);
  if (scenario.id === "rsc-nav")
    holds("all 48 products", facts.rsc?.skus.split(" ").length === 48, facts.rsc);
  if (scenario.id === "server-action")
    equal("action result", facts.result, '{"ok":true,"count":1}');
  if (other.image) equal("image size", facts.image, "1200x630");
  if (other.sha256) equal("body", facts.sha256, other.sha256);

  const { timing } = facts;
  if (scenario.id === "dashboard") {
    // Each widget arrives after its own service has answered, and does not wait for a slower one.
    for (const [name, delay] of Object.entries(WIDGETS)) {
      holds(
        `${name} streams`,
        timing[name] >= delay - 2 && timing[name] < delay + 35,
        timing[name],
      );
    }
    holds("shell comes first", timing.firstByte < timing.revenue, timing);
  }
  if (scenario.id === "api-chat") {
    holds(
      "50 events, one by one",
      timing.events === 50 && timing.maxGap < 45 && timing.medianGap > 15,
      timing,
    );
    holds("lasts about 1 s", timing.lastEvent > 950 && timing.lastEvent < 1200, timing);
  }
  if (scenario.id === "api-csv") holds("streams", timing.firstByte < timing.end * 0.5, timing);
  if (scenario.id === "isr-product") {
    holds(
      "cache hit",
      [facts.headers["x-nextjs-cache"], facts.headers["x-vinext-cache"]].includes("HIT"),
      facts.headers,
    );
  }
  return checks;
}

function firstDifference(actual, expected) {
  let index = 0;
  while (index < actual.length && actual[index] === expected[index]) index++;
  const from = Math.max(0, index - 60);
  return { actual: actual.slice(from, index + 160), expected: expected.slice(from, index + 160) };
}

/** Why a target does not run a scenario, or undefined. */
function unsupported(scenario, target) {
  if (scenario.mixed) return "Made of other scenarios, which are checked one by one";
  if (target === "next-vercel-fn" && STATIC_ON_CDN.includes(scenario.id)) {
    return "Vercel's CDN serves this without a function";
  }
  if (target === "next-vercel-fn" && scenario.id === "isr-churn") {
    return "Vercel's CDN answers every request, and calls the function only to regenerate a page, at most once a second for each. browsercheck.mjs checks the regenerated page.";
  }
  return undefined;
}

// --- Main -----------------------------------------------------------------------------------

const targets = option("targets") ?? TARGETS;
if (!targets.includes(REFERENCE)) targets.push(REFERENCE);
targets.sort((a, b) => (b === REFERENCE) - (a === REFERENCE));
const chosen = option("scenarios");
const scenarios = SCENARIOS.filter(({ id }) => !chosen || chosen.includes(id));

const cells = [];
const references = new Map();
const backend = await startBackends({ database: true });
const browser = await launchBrowser();
try {
  const context = await browser.newContext({ javaScriptEnabled: false });
  await context.route("**/*", (route) => route.abort());
  const tab = await context.newPage();
  for (const target of targets) {
    const server = await startTarget(target, { port: PORT, cpu: "0-3" });
    try {
      for (const scenario of scenarios) {
        const cell = { scenario: scenario.id, target };
        cells.push(cell);
        const reason = unsupported(scenario, target);
        if (reason) {
          Object.assign(cell, { result: "not applicable", reason });
          continue;
        }
        const note = NOTES[`${scenario.id} ${target}`];
        if (note) cell.note = note;
        try {
          const described = await describe(tab, scenario, await measure(scenario, target, backend));
          if (target === REFERENCE) references.set(scenario.id, described);
          const reference = references.get(scenario.id);
          if (!reference) throw new Error(`${REFERENCE} gave no answer to compare with`);
          Object.assign(cell, described.facts);
          cell.checks = compare(scenario, described, reference);
          for (const [name, check] of Object.entries(cell.checks)) {
            const known =
              KNOWN[`${scenario.id} ${target} ${name}`] ?? KNOWN[`${scenario.id} * ${name}`];
            if (!check.ok && known) check.reason = known;
          }
          const failed = Object.values(cell.checks).filter(({ ok }) => !ok);
          cell.result =
            failed.length === 0
              ? "same"
              : failed.every(({ reason }) => reason)
                ? "known difference"
                : "FAILED";
        } catch (error) {
          Object.assign(cell, {
            result: "FAILED",
            error: error.stack,
            log: server.logs().slice(-2000),
          });
        }
      }
    } finally {
      await server.stop();
    }
  }
} finally {
  await browser.close();
  await backend.stop();
}

if (!chosen && targets.length === TARGETS.length) {
  fs.writeFileSync(
    RESULT,
    `${JSON.stringify({ at: new Date().toISOString(), reference: REFERENCE, cells }, null, 2)}\n`,
  );
}
const MARKS = {
  same: "same",
  "known difference": "known",
  "not applicable": "-",
  FAILED: "FAILED",
};
console.table(
  Object.fromEntries(
    scenarios.map(({ id }) => [
      id,
      Object.fromEntries(
        cells
          .filter(({ scenario }) => scenario === id)
          .map(({ target, result, bytes, upstream }) => [
            target,
            bytes === undefined
              ? MARKS[result]
              : `${MARKS[result]} ${bytes} B, ${upstream.total} calls`,
          ]),
      ),
    ]),
  ),
);
for (const { scenario, target, result, checks = {}, error, log } of cells) {
  if (error) console.log(`${scenario} on ${target}: ${error}\n${log}`);
  for (const [name, check] of Object.entries(checks)) {
    if (!check.ok)
      console.log(`${check.reason ? "known" : "FAILED"}: ${scenario} on ${target}: ${name}`, check);
  }
  if (result === "FAILED") process.exitCode = 1;
}
