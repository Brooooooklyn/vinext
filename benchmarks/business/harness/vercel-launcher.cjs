#!/usr/bin/env node
// Runs the Node.js functions of a `vercel build` in one process, without Vercel's platform.
//
//   PORT=3000 node harness/vercel-launcher.cjs targets/next-vercel
//   node harness/vercel-launcher.cjs --assemble targets/next-vercel
//
// It does what Vercel's proxy does between the client and a function, and nothing else:
//
//   1. It matches the request against the routes in .vercel/output/config.json. That rewrites the
//      path, sets request headers, and finds the output. The result is cached per path.
//   2. If a route names the middleware, which is the function that `vercel build` makes from
//      proxy.ts, it calls that first. It applies the response as the proxy does: new request
//      headers, a rewrite, headers for the client, or the whole response.
//   3. It calls the function's own launcher, which holds Next.js in minimal mode, with the original
//      path, the route's parameters in the query (nxtPid=42), and x-matched-path: /products/[id].
//
// The semantics are those of the Build Output API and of the `vercel dev` server in the CLI.
//
// Not emulated: the CDN. A request that it would answer without a function gets a 501: static
// files, prerendered pages, ISR pages and the static 404 page. Requests that pass by the
// prerendered page (Server Actions, draft mode) and on-demand revalidation do run the function.
// The response headers and compression that the CDN adds are missing too, as are Vercel's data
// cache (Next.js uses its own cache, in this process's memory) and its geolocation headers.
//
// Every function loads on the first request to it, as it does on Vercel. There, each function
// has its own process. Here they share this one.
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const PHASES = ["filesystem", "miss", "rewrite", "resource", "hit", "error"];

// --- Assembly -------------------------------------------------------------------------------

/**
 * A function directory of the build output holds only its launcher and its own manifests. The rest
 * is in the project, listed in .vc-config.json. This makes complete directories: copies of the
 * former, links to the latter. Links also mean that functions share the modules they have in
 * common, so that Next.js, which keeps state in modules and in globals, works with several
 * functions in one process.
 *
 * It also writes index.json with the routes and outputs, so that a start reads only that.
 */
function assemble(project) {
  const output = path.join(project, ".vercel/output");
  const target = path.join(project, ".vercel/launcher");
  const functionsDir = path.join(output, "functions");
  const config = readJson(path.join(output, "config.json"));
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });

  /** Output path, such as "/products/[id].rsc": what serves it. */
  const outputs = {};
  const functions = [];
  const ids = new Map();

  const staticDir = path.join(output, "static");
  for (const file of listFiles(staticDir)) {
    const name = config.overrides?.[file]?.path ?? file;
    outputs[outputPath(name)] = { static: file };
  }

  const prerenders = new Map();
  for (const entry of listFunctions(functionsDir)) {
    if (entry.prerender) {
      prerenders.set(entry.name, readJson(entry.file));
      continue;
    }
    const source = fs.realpathSync(entry.file);
    let id = ids.get(source);
    if (id === undefined) {
      id = functions.length;
      ids.set(source, id);
      functions.push(assembleFunction(project, source, target, id));
    }
    outputs[outputPath(entry.name)] = { function: id };
  }
  for (const [name, prerender] of prerenders) {
    const entry = outputs[outputPath(name)];
    if (!entry) throw new Error(`${name}.prerender-config.json has no function`);
    entry.prerender = {
      bypassToken: prerender.bypassToken,
      bypassFor: prerender.experimentalBypassFor ?? [],
      allowQuery: prerender.allowQuery,
      allowHeader: prerender.allowHeader,
    };
  }

  const index = { key: buildKey(output), routes: config.routes ?? [], outputs, functions };
  fs.writeFileSync(path.join(target, "index.json"), JSON.stringify(index));
  return index;
}

function assembleFunction(project, source, target, id) {
  const name = path.relative(path.join(project, ".vercel/output/functions"), source);
  const config = readJson(path.join(source, ".vc-config.json"));
  if (!config.runtime.startsWith("nodejs")) {
    throw new Error(`${name} runs on ${config.runtime}, but only Node.js functions are supported`);
  }
  const directory = `${id}-${name.replace(/\.func$/, "").replace(/[^\w-]+/g, "_")}`;
  const to = path.join(target, directory);
  // The launcher finds the function's files by its own path, so it cannot be a link.
  fs.cpSync(source, to, { recursive: true });
  const files = Object.entries(config.filePathMap ?? {});
  for (const [name, file] of files) {
    const link = path.join(to, name);
    const original = path.resolve(project, file);
    if (!fs.existsSync(original)) throw new Error(`${original} is missing: build again`);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(original, link);
  }
  return {
    name,
    directory,
    handler: config.handler,
    useWebApi: config.useWebApi === true,
    environment: config.environment ?? {},
    files: files.length,
  };
}

/** `index` is the root, as in all Next.js outputs. */
const outputPath = (name) => (name === "index" ? "/" : `/${name}`);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Tells one build from the next, without reading it. */
function buildKey(output) {
  const { ino, mtimeMs, size } = fs.statSync(path.join(output, "config.json"));
  return `${ino}-${mtimeMs}-${size}`;
}

function* listFiles(directory, prefix = "") {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      yield* listFiles(path.join(directory, entry.name), `${prefix}${entry.name}/`);
    } else {
      yield prefix + entry.name;
    }
  }
}

function* listFunctions(directory, prefix = "") {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.name.endsWith(".func")) {
      yield { name: prefix + entry.name.slice(0, -".func".length), file };
    } else if (entry.isDirectory()) {
      yield* listFunctions(file, `${prefix}${entry.name}/`);
    } else if (entry.name.endsWith(".prerender-config.json")) {
      const name = prefix + entry.name.slice(0, -".prerender-config.json".length);
      yield { name, file, prerender: true };
    }
  }
}

// --- Routing --------------------------------------------------------------------------------

/** One router per build. It throws at once for a route feature that it does not know. */
function createRouter({ routes, outputs }) {
  const phases = new Map([[null, []]]);
  let phase = null;
  for (const route of routes) {
    if (route.handle) {
      phase = route.handle;
      if (!PHASES.includes(phase)) throw new Error(`Unknown routing phase ${phase}`);
      if (!phases.has(phase)) phases.set(phase, []);
    } else {
      phases.get(phase).push(compileRoute(route));
    }
  }

  // The request's values that the routes test. Together with the path, they decide the result.
  const tested = new Map();
  for (const list of phases.values()) {
    for (const route of list) {
      for (const { type, key } of route.conditions) tested.set(`${type}:${key}`, { type, key });
    }
  }
  const testedValues = [...tested.values()];

  // Bounded, because clients choose the paths.
  const cache = new Map();
  const CACHE_LIMIT = 20_000;

  /**
   * `start` is the index in the first phase at which to start: after the middleware, the next one.
   */
  return function route(start, pathname, search, headers) {
    let cacheKey = `${start}\n${pathname}`;
    for (const { type, key } of testedValues) {
      const value = requestValue(type, key, headers, search);
      cacheKey += value === undefined ? "\n" : `\n=${value}`;
    }
    let result = cache.get(cacheKey);
    if (!result) {
      result = resolve(start, pathname, search, headers);
      if (cache.size >= CACHE_LIMIT) cache.clear();
      cache.set(cacheKey, result);
    }
    return result;
  };

  function resolve(start, pathname, search, headers) {
    const state = {
      pathname,
      query: "",
      status: undefined,
      /** Changes to the request's headers: name to value, or undefined to delete it. */
      headers: new Map(),
      get: (type, key) =>
        type === "header" && state.headers.has(key)
          ? state.headers.get(key)
          : requestValue(type, key, headers, search),
    };

    const first = phases.get(null);
    for (let index = start; index < first.length; index++) {
      const route = first[index];
      const matched = matchRoute(route, state);
      if (!matched) continue;
      applyRoute(route, matched, state);
      if (route.location && state.status >= 300 && state.status < 400) {
        return {
          kind: "redirect",
          status: state.status,
          location: expand(route.location, matched),
        };
      }
      if (route.middlewarePath) {
        const { function: id } = outputs[route.middlewarePath] ?? {};
        if (id === undefined) throw new Error(`${route.middlewarePath} is not a function`);
        return { ...finish(state), kind: "middleware", function: id, next: index + 1 };
      }
      if (!route.continues) break;
    }

    let found = find(state);
    for (const name of ["filesystem", "miss", "rewrite", "resource"]) {
      if (found) break;
      for (const route of phases.get(name) ?? []) {
        const matched = matchRoute(route, state);
        if (!matched) continue;
        applyRoute(route, matched, state);
        if (route.check && (found = find(state))) break;
        if (!route.continues && !route.check) break;
      }
      found ??= find(state);
    }
    return found ?? { kind: "static", file: "the static 404 page", status: 404 };
  }

  /** The output at the current path, if there is one. */
  function find(state) {
    const output = outputs[state.pathname] ?? outputs[decode(state.pathname)];
    if (!output) return undefined;
    if (output.static !== undefined) {
      return { kind: "static", file: output.static, status: state.status };
    }
    const matchedPath = state.pathname === "/index" ? "/" : state.pathname;
    return {
      ...finish(state),
      kind: "function",
      function: output.function,
      prerender: output.prerender,
      matchedPath,
    };
  }
}

const finish = ({ pathname, query, headers }) => ({ pathname, query, headers: [...headers] });

function compileRoute(route) {
  const known =
    /^(src|dest|headers|status|continue|check|override|important|has|missing|transforms|caseSensitive|middleware(Path|RawSrc))$/;
  const unknown = Object.keys(route).filter((name) => !known.test(name));
  if (unknown.length > 0) throw new Error(`Unknown route option ${unknown.join(", ")}`);

  const source = `${route.src.startsWith("^") ? "" : "^"}${route.src}${route.src.endsWith("$") ? "" : "$"}`;
  const condition = (expected) => (item) => {
    if (!["header", "cookie", "query", "host"].includes(item.type)) {
      throw new Error(`Unknown route condition ${item.type}`);
    }
    if (item.value !== undefined && typeof item.value !== "string") {
      throw new Error("Route conditions with operators are not supported");
    }
    const key = item.type === "header" ? item.key.toLowerCase() : (item.key ?? "");
    const pattern = item.value === undefined ? undefined : new RegExp(`^${item.value}$`);
    return { type: item.type, key, pattern, expected };
  };
  const transforms = (route.transforms ?? []).map(({ type, op, target, args }) => {
    if (type !== "request.headers" || !["set", "append", "delete"].includes(op)) {
      throw new Error(`Unknown route transform ${op} ${type}`);
    }
    return { op, key: target.key.toLowerCase(), args };
  });
  const location = Object.entries(route.headers ?? {}).find(([key]) => /^location$/i.test(key));
  return {
    pattern: new RegExp(source, route.caseSensitive ? "" : "i"),
    conditions: [
      ...(route.has ?? []).map(condition(true)),
      ...(route.missing ?? []).map(condition(false)),
    ],
    dest: route.dest,
    status: route.status,
    location: location?.[1],
    check: route.check === true,
    // `vercel build` marks the route that names a Server Action for the logs in the same way as
    // the end of the phase. Taken literally, an action would skip the middleware after it.
    continues: route.continue === true || (route.transforms !== undefined && !route.dest),
    middlewarePath: route.middlewarePath,
    transforms,
  };
}

/** The captures of a route that matches, else null. Conditions add their named groups. */
function matchRoute(route, state) {
  const match = route.pattern.exec(state.pathname);
  if (!match) return null;
  let groups = match.groups;
  for (const { type, key, pattern, expected } of route.conditions) {
    const value = state.get(type, key);
    const tested = value === undefined || !pattern ? value !== undefined : pattern.exec(value);
    if (Boolean(tested) !== expected) return null;
    if (tested?.groups) groups = { ...groups, ...tested.groups };
  }
  return { match, groups };
}

function applyRoute(route, matched, state) {
  if (route.status !== undefined) state.status = route.status;
  for (const { op, key, args } of route.transforms) {
    const current = state.get("header", key);
    const value = args === undefined ? undefined : expand(args, matched);
    const joined = op === "append" && current !== undefined ? `${current}, ${value}` : value;
    state.headers.set(key, op === "delete" ? undefined : joined);
  }
  if (route.dest !== undefined) {
    const [pathname, query] = split(route.dest);
    state.pathname = expand(pathname, matched);
    if (!state.pathname.startsWith("/")) state.pathname = `/${state.pathname}`;
    if (query) {
      // A path may contain characters that have a meaning in a query.
      const added = expand(query, matched, (value) => value.replace(/[&+#]/g, encodeURIComponent));
      state.query = state.query ? `${state.query}&${added}` : added;
    }
  }
}

/** Replaces $1 and $name with what the route captured. */
function expand(template, { match, groups }, transform = (value) => value) {
  return template.replace(/\$(\w+)/g, (_, name) =>
    transform((/^\d+$/.test(name) ? match[Number(name)] : groups?.[name]) ?? ""),
  );
}

function requestValue(type, key, headers, search) {
  if (type === "header") return headers[key];
  if (type === "host") return headers.host;
  if (type === "query") return new URLSearchParams(search).get(key) ?? undefined;
  return readCookie(headers.cookie, key);
}

function readCookie(header, name) {
  for (const pair of header?.split(";") ?? []) {
    const at = pair.indexOf("=");
    if (at !== -1 && pair.slice(0, at).trim() === name) return decode(pair.slice(at + 1).trim());
  }
  return undefined;
}

/** A URL's path, and its query without the question mark. */
function split(url) {
  const at = url.indexOf("?");
  return at === -1 ? [url, ""] : [url.slice(0, at), url.slice(at + 1)];
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// --- Functions ------------------------------------------------------------------------------

/** Loads the functions of an assembled build, each on its first use. */
function createLoader(directory, functions) {
  const handlers = [];
  // A launcher changes the working directory to its own when it loads, and Next.js later resolves
  // its files against the current one. Next.js passes on where a page's function is, so any fixed
  // directory works for pages, but the middleware expects its own.
  const middleware = functions.find((fn) => fn.useWebApi);
  process.chdir(middleware ? path.join(directory, middleware.directory) : directory);
  const home = process.cwd();

  return (id) => {
    if (handlers[id]) return handlers[id];
    const { directory: name, handler, environment } = functions[id];
    Object.assign(process.env, environment);
    try {
      const loaded = require(path.join(directory, name, handler));
      return (handlers[id] = loaded.default ?? loaded);
    } finally {
      process.chdir(home);
    }
  };
}

/** What Vercel's runtime gives to functions. Work after the response just runs in this process. */
function installRequestContext() {
  const context = {
    waitUntil(work) {
      const promise = typeof work === "function" ? work() : work;
      Promise.resolve(promise).catch((error) => console.error("Error in waitUntil:", error));
    },
  };
  globalThis[Symbol.for("@vercel/request-context")] = { get: () => context };
}

// --- Middleware -----------------------------------------------------------------------------

const NOT_OVERRIDABLE = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "te",
  "upgrade",
  "trailer",
]);
const HOP_BY_HOP = new Set(["date", "connection", "content-length", "transfer-encoding"]);

/**
 * Calls the middleware. Returns undefined if it answered the request, else the URL to go on with.
 * It gets no request body: the function after it can read that only once.
 */
async function runMiddleware(handler, req, res) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const origin = `${req.headers["x-forwarded-proto"]}://${req.headers.host}`;
  const response = await handler(new Request(origin + req.url, { method: req.method, headers }));

  overrideHeaders(req.headers, response.headers);
  let next = false;
  let rewrite;
  const toClient = [];
  for (const [name, value] of response.headers) {
    if (name === "x-middleware-next") next = value === "1";
    else if (name === "x-middleware-rewrite") rewrite = value;
    else if (!HOP_BY_HOP.has(name)) {
      // The page sees them too: Next.js reads cookies that the middleware sets.
      if (!name.startsWith("x-middleware-")) toClient.push([name, value]);
      if (name !== "content-type") req.headers[name] = value;
    }
  }

  if (!next && rewrite === undefined) {
    const body = Buffer.from(await response.arrayBuffer());
    res.statusCode = response.status;
    for (const [name, value] of toClient) res.appendHeader(name, value);
    res.setHeader("content-length", body.length);
    res.end(body);
    return undefined;
  }
  addHeaders(res, toClient);
  if (rewrite === undefined) return req.url;
  const url = new URL(rewrite, origin + req.url);
  // Next.js writes loopback addresses as localhost.
  const host = (value) => value.replace(/^(127\.\d+\.\d+\.\d+|\[::1\])(?=:|$)/, "localhost");
  if (host(url.host) !== host(req.headers.host ?? "")) {
    unsupported(res, `the middleware's rewrite to ${url.origin}, which Vercel's proxy handles`);
    return undefined;
  }
  return url.pathname + url.search;
}

/** Applies NextResponse.next({ request: { headers } }), which lists all headers that remain. */
function overrideHeaders(request, response) {
  const list = response.get("x-middleware-override-headers");
  if (!list) return;
  response.delete("x-middleware-override-headers");
  const names = new Set(list.split(",").map((name) => name.trim()));
  for (const name of Object.keys(request)) {
    if (!NOT_OVERRIDABLE.has(name) && !names.has(name)) delete request[name];
  }
  for (const name of names) {
    if (NOT_OVERRIDABLE.has(name)) continue;
    const value = response.get(`x-middleware-request-${name}`);
    if (value) request[name] = value;
    else delete request[name];
    response.delete(`x-middleware-request-${name}`);
  }
}

/** Adds the middleware's headers to the function's response, whose own headers win. */
function addHeaders(res, headers) {
  if (headers.length === 0) return;
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    for (const [name, value] of headers) {
      if (name === "set-cookie") {
        const current = [res.getHeader(name) ?? []].flat();
        if (!current.includes(value)) res.appendHeader(name, value);
      } else if (!res.hasHeader(name)) {
        res.setHeader(name, value);
      }
    }
    return writeHead.apply(res, args);
  };
}

// --- Server ---------------------------------------------------------------------------------

function unsupported(res, what) {
  res.writeHead(501, { "content-type": "text/plain; charset=utf-8" });
  res.end(`vercel-launcher.cjs runs functions only, and does not serve ${what}.\n`);
}

/** How a request to a prerendered page may reach the function. */
function bypassesPrerender({ bypassToken, bypassFor }, headers) {
  if (readCookie(headers.cookie, "__prerender_bypass") === bypassToken) return true;
  return bypassFor.some(({ type, key, value }) => {
    const actual = requestValue(type, key.toLowerCase(), headers, "");
    return actual !== undefined && (value === undefined || new RegExp(`^${value}$`).test(actual));
  });
}

function createHandler(directory, index) {
  const route = createRouter(index);
  const load = createLoader(directory, index.functions);

  return async function handle(req, res) {
    const { headers } = req;
    headers["x-forwarded-host"] = headers.host ?? "localhost";
    headers["x-forwarded-proto"] = "http";
    headers["x-forwarded-for"] = req.socket.remoteAddress;
    // Clients cannot set what the proxy tells the function.
    delete headers["x-matched-path"];
    delete headers["x-now-route-matches"];

    let [pathname, search] = split(req.url);
    let result = route(0, pathname, search, headers);
    while (result.kind === "middleware") {
      setHeaders(headers, result.headers);
      const url = await runMiddleware(load(result.function), req, res);
      if (url === undefined) return;
      if (url === req.url) {
        pathname = result.pathname;
      } else {
        req.url = url;
        [pathname, search] = split(url);
      }
      result = route(result.next, pathname, search, headers);
    }

    if (result.kind === "redirect") {
      const location = search ? `${result.location}?${search}` : result.location;
      res.writeHead(result.status, { location });
      res.end();
      return;
    }
    if (result.kind === "static") return unsupported(res, `static files (${result.file})`);

    setHeaders(headers, result.headers);
    const { prerender, matchedPath, query } = result;
    if (prerender && headers["x-prerender-revalidate"] === prerender.bypassToken) {
      // The proxy fills its cache: it asks for the output itself, with nothing of this request.
      const allowed = new Set(prerender.allowHeader);
      if (prerender.allowHeader) {
        for (const name of Object.keys(headers)) if (!allowed.has(name)) delete headers[name];
      }
      headers["x-now-route-matches"] = query;
      req.url = `${matchedPath === "/" ? "/index" : matchedPath}${query && `?${query}`}`;
    } else {
      if (prerender && !bypassesPrerender(prerender, headers)) {
        return unsupported(res, `prerendered and ISR pages (${matchedPath})`);
      }
      if (query) req.url += `${req.url.includes("?") ? "&" : "?"}${query}`;
    }
    headers["x-matched-path"] = matchedPath;
    await load(result.function)(req, res);
  };
}

function setHeaders(headers, changes) {
  for (const [name, value] of changes) {
    if (value === undefined) delete headers[name];
    else headers[name] = value;
  }
}

function start(project) {
  const output = path.join(project, ".vercel/output");
  const directory = path.join(project, ".vercel/launcher");
  const file = path.join(directory, "index.json");
  let index = fs.existsSync(file) ? readJson(file) : undefined;
  if (index?.key !== buildKey(output)) index = assemble(project);

  // What Vercel sets for every function, as far as it can matter here.
  process.env.VERCEL ??= "1";
  process.env.VERCEL_ENV ??= "production";
  process.env.NODE_ENV ??= "production";
  installRequestContext();

  const handle = createHandler(directory, index);
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end("FUNCTION_INVOCATION_FAILED\n");
    });
  });
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOSTNAME ?? "127.0.0.1";
  server.listen(port, host, () => console.log(`Functions of ${project} on http://${host}:${port}`));
  // Node.js writes its compile cache (NODE_COMPILE_CACHE) only when it exits by itself.
  process.once("SIGTERM", () => process.exit(0));
}

module.exports = { assemble };

if (require.main === module) {
  const args = process.argv.slice(2);
  const project = args.find((arg) => !arg.startsWith("--"));
  if (!project || args.length > 2 || (args.length === 2 && !args.includes("--assemble"))) {
    console.error("Usage: node harness/vercel-launcher.cjs [--assemble] <project>");
    process.exit(2);
  }
  if (args.includes("--assemble")) console.table(assemble(path.resolve(project)).functions);
  else start(path.resolve(project));
}
