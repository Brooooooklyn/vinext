/**
 * What the browser downloads on a first visit to an app with both routers.
 *
 * The client bundle imports modules the server uses too, so one new import, or
 * one shim missing from the chunk lists in build/client-build-config.ts, can add
 * server code or the other router's runtime to every page. Nothing breaks when
 * that happens, so these tests read the chunk graph.
 */
import fs from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { createBuilder, type Rolldown } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import vinext from "../packages/vinext/src/index.js";
import type { NextConfig } from "../packages/vinext/src/config/next-config.js";
import { startProdServer } from "../packages/vinext/src/server/prod-server.js";

const ROOT_NODE_MODULES = path.resolve(import.meta.dirname, "../node_modules");
const VINEXT_SRC = `${path.resolve(import.meta.dirname, "../packages/vinext/src")}${path.sep}`;

const FIXTURE_FILES = {
  "package.json": '{"private":true,"type":"module"}',
  "app/layout.tsx": `import Link from "next/link";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html><body><nav><Link href="/about">About</Link><Link href="/legacy">Legacy</Link></nav>{children}</body></html>;
}`,
  "app/page.tsx": `import Image from "next/image";
import { Counter } from "./counter";
export default function Page() {
  return <main><Image src="/logo.png" alt="" width={10} height={10} /><Counter /></main>;
}`,
  "app/counter.tsx": `"use client";
import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
export function Counter() {
  const [count, setCount] = useState(0);
  const pathname = usePathname();
  const router = useRouter();
  return <button onClick={() => { setCount(count + 1); router.refresh(); }}>{pathname}{count}</button>;
}`,
  "app/about/page.tsx": `export default function About() { return <p>about</p>; }`,
  "app/about/error.tsx": `"use client";
export default function AboutError() { return <p>error</p>; }`,
  "app/not-found.tsx": `export default function NotFound() { return <p>not found</p>; }`,
  "pages/_app.tsx": `export default function App({ Component, pageProps }: any) { return <Component {...pageProps} />; }`,
  "pages/legacy.tsx": `import Head from "next/head";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/router";
export default function Legacy() {
  const router = useRouter();
  return <main><Head><title>Legacy</title></Head><Image src="/logo.png" alt="" width={10} height={10} />
    <Link href="/about">About</Link><button onClick={() => router.push("/hooks")}>{router.pathname}</button></main>;
}`,
  "pages/hooks.tsx": `import { usePathname } from "next/navigation";
export default function Hooks() { return <p>{usePathname()}</p>; }`,
  "pages/failed.tsx": `import NextError from "next/error";
export default function Failed() { return <NextError statusCode={500} />; }`,
  "pages/product.tsx": `export function getServerSideProps({ query }: any) {
  if (query.fail) throw new Error("no database");
  return query.gone ? { notFound: true } : { props: {} };
}
export default function Product() { return <p>product</p>; }`,
};

/** The rendered part of one vinext module, keyed by its path in packages/vinext/src. */
type VinextModule = { module: string; exports: string[] };

class ClientBundle {
  readonly #chunks: Map<string, Rolldown.OutputChunk>;

  constructor(chunks: Rolldown.OutputChunk[]) {
    this.#chunks = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  }

  #vinextModules(chunk: Rolldown.OutputChunk): VinextModule[] {
    return Object.entries(chunk.modules).flatMap(([id, { renderedLength, renderedExports }]) =>
      id.startsWith(VINEXT_SRC) && renderedLength > 0
        ? [
            {
              module: id
                .slice(VINEXT_SRC.length)
                .split(path.sep)
                .join("/")
                .replace(/\?.*$/, "")
                .replace(/\.tsx?$/, ""),
              exports: renderedExports,
            },
          ]
        : [],
    );
  }

  /** Every vinext module the build puts in a client chunk, loaded or not. */
  all(): VinextModule[] {
    return [...this.#chunks.values()].flatMap((chunk) => this.#vinextModules(chunk));
  }

  /** The npm packages the build puts in these files' chunks, or in any client chunk. */
  packages(files: string[] = [...this.#chunks.keys()]): string[] {
    const ids = files.flatMap((file) => this.#chunks.get(file)!.moduleIds);
    const names = ids.flatMap(
      (id) => /.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)?.[1] ?? [],
    );
    return [...new Set(names.map((name) => name.split(path.sep).join("/")))];
  }

  /** The chunk a module ends up in. */
  chunkOf(matches: string | RegExp): Rolldown.OutputChunk {
    const chunks = [...this.#chunks.values()].filter((chunk) =>
      typeof matches === "string"
        ? this.#vinextModules(chunk).some(({ module }) => module === matches)
        : chunk.moduleIds.some((id) => matches.test(id.split(path.sep).join("/"))),
    );
    expect(chunks, `client chunks with ${matches}`).toHaveLength(1);
    return chunks[0]!;
  }

  #withStaticImports(entries: Rolldown.OutputChunk[]): Rolldown.OutputChunk[] {
    const reached = new Set<Rolldown.OutputChunk>();
    const visit = (chunk: Rolldown.OutputChunk | undefined) => {
      if (!chunk || reached.has(chunk)) return;
      reached.add(chunk);
      for (const file of chunk.imports) visit(this.#chunks.get(file));
    };
    for (const entry of entries) visit(entry);
    return [...reached];
  }

  /** The files the browser needs to run these chunks. */
  filesLoadedWith(...entries: Rolldown.OutputChunk[]): string[] {
    return this.#withStaticImports(entries).map((chunk) => chunk.fileName);
  }

  /** The vinext modules that load with these chunks, through static imports. */
  loadedWith(...entries: Rolldown.OutputChunk[]): string[] {
    return this.#withStaticImports(entries).flatMap((chunk) =>
      this.#vinextModules(chunk).map(({ module }) => module),
    );
  }

  /** The vinext modules that load when this chunk's own import() calls run. */
  loadedOnDemandBy(chunk: Rolldown.OutputChunk): string[] {
    return this.loadedWith(...chunk.dynamicImports.map((file) => this.#chunks.get(file)!));
  }
}

async function createFixture(files: Record<string, string>): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "vinext-client-bundle-")));
  await fs.symlink(ROOT_NODE_MODULES, path.join(root, "node_modules"), "junction");
  for (const [file, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source, "utf8");
  }
  return root;
}

async function buildClient(root: string, nextConfig: NextConfig): Promise<ClientBundle> {
  let chunks: Rolldown.OutputChunk[] = [];
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [
      vinext({ appDir: root, nextConfig }),
      {
        name: "test:collect-client-chunks",
        applyToEnvironment: (environment) => environment.name === "client",
        generateBundle(_options, bundle) {
          chunks = Object.values(bundle).filter((output) => output.type === "chunk");
        },
      },
    ],
  });
  await builder.buildApp();
  return new ClientBundle(chunks);
}

/** Config and request code that shares a file with code the browser runs. */
const SERVER_ONLY_EXPORTS: Record<string, string[]> = {
  "config/config-matchers": [
    "applyLocaleToRoutes",
    "applyMiddlewareRequestHeaders",
    "matchHeaders",
    "proxyExternalRequest",
  ],
  "server/app-rsc-cache-busting": [
    "applyRscCompatibilityIdHeader",
    "applyRscDeploymentIdHeader",
    "createCanonicalRscRequestUrl",
    "createRscRedirectLocation",
    "keepOnlyValidatedRscCacheBustingSearchParam",
    "resolveInvalidRscCacheBustingRequest",
  ],
  "server/headers": [
    "INTERNAL_HEADERS",
    "VINEXT_CACHE_HEADER",
    "VINEXT_INTERNAL_HEADERS",
    "VINEXT_PRERENDER_SECRET_HEADER",
    "VINEXT_REVALIDATE_HEADER",
    "VINEXT_TIMING_HEADER",
  ],
};

/** Modules that only run on the server, though modules the browser loads import them. */
const SERVER_ONLY_MODULES = [
  "config/header-params",
  "server/fetch-forbidden-method",
  "server/request-pipeline",
  "utils/middleware-request-headers",
];

/** The App Router runtime: what it takes to render and navigate a Flight tree. */
const APP_ROUTER_RUNTIME = [
  "server/app-elements-wire",
  "server/app-rsc-cache-busting",
  "server/navigation-planner",
  "shims/app-router-navigation",
  "shims/default-forbidden",
  "shims/default-global-error",
  "shims/default-unauthorized",
  "shims/error-boundary",
  "shims/http-access-error-fallback",
  "shims/slot",
];

/** Resolves which router owns a URL after config rewrites. */
const REWRITE_AWARE_OWNER = "shims/internal/hybrid-client-route-owner";

/** Where next/image loads unpic: the browser needs it only for some images. */
const UNPIC_OWNER = "shims/image-unpic";

const CONFIG_RULES: NextConfig = {
  redirects: async () => [{ source: "/old", destination: "/about", permanent: false }],
  rewrites: async () => ({
    beforeFiles: [{ source: "/before/:slug", destination: "/about" }],
    afterFiles: [],
    fallback: [{ source: "/fallback/:slug", destination: "/legacy" }],
  }),
};

describe.each([
  { name: "without config rewrites", nextConfig: {}, hasRewrites: false },
  { name: "with config rewrites and redirects", nextConfig: CONFIG_RULES, hasRewrites: true },
])("client bundle of an App and Pages Router app $name", ({ nextConfig, hasRewrites }) => {
  let root = "";
  let bundle: ClientBundle;

  beforeAll(async () => {
    root = await createFixture(FIXTURE_FILES);
    bundle = await buildClient(root, nextConfig);
  }, 120_000);

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const appEntry = () => bundle.chunkOf("server/app-browser-entry");
  const pagesEntry = () => bundle.chunkOf(/virtual:vinext-client-entry$/);
  const page = (name: string) => bundle.chunkOf(new RegExp(`/pages/${name}\\.tsx$`));

  it("has no server-only code in any client chunk", () => {
    const modules = bundle.all();
    // The browser does use these files, so an empty result isn't a renamed one.
    for (const [module, serverOnly] of Object.entries(SERVER_ONLY_EXPORTS)) {
      const rendered = modules.filter((entry) => entry.module === module);
      expect(rendered, module).toHaveLength(1);
      expect(
        rendered[0]!.exports.filter((name) => serverOnly.includes(name)),
        module,
      ).toEqual([]);
    }
    expect(modules.filter(({ module }) => SERVER_ONLY_MODULES.includes(module))).toEqual([]);
  });

  it("loads the App Router runtime with the App Router entry only", () => {
    expect(bundle.loadedWith(appEntry())).toEqual(expect.arrayContaining(APP_ROUTER_RUNTIME));
    for (const name of ["_app", "legacy", "hooks", "failed"]) {
      const loaded = bundle.loadedWith(pagesEntry(), page(name));
      expect(
        loaded.filter((module) => APP_ROUTER_RUNTIME.includes(module)),
        `pages/${name}`,
      ).toEqual([]);
    }
  });

  it("loads the next/navigation hooks only on the Pages Router pages that use them", () => {
    expect(bundle.loadedWith(appEntry())).toContain("shims/navigation");
    expect(bundle.loadedWith(pagesEntry(), page("legacy"))).not.toContain("shims/navigation");
    expect(bundle.loadedWith(pagesEntry(), page("hooks"))).toContain("shims/navigation");
  });

  it("loads no Pages Router shims with the App Router entry and next/link", () => {
    const loaded = bundle.loadedWith(appEntry(), bundle.chunkOf("shims/link"));
    expect(
      loaded.filter((module) =>
        ["shims/error", "shims/head", "shims/head-state", "shims/router"].includes(module),
      ),
    ).toEqual([]);
  });

  it("gives next/link the App Router runtime the entry has already loaded", () => {
    // A click right after hydration must not wait for another request.
    const loaded = bundle.loadedWith(appEntry());
    expect(loaded).toContain("shims/internal/link-app-runtime");
    const link = bundle.chunkOf("shims/link");
    expect(link.dynamicImports).toContain(
      bundle.chunkOf("shims/internal/link-app-runtime").fileName,
    );
  });

  // unpic has the URL formats of every image CDN, and ipaddr.js parses every
  // form of an address: 10 KB compressed that most images have no use for.
  it("loads next/image without the libraries only some remote images need", () => {
    const image = bundle.chunkOf("shims/image");
    for (const entries of [
      [appEntry(), image],
      [pagesEntry(), page("legacy")],
    ]) {
      expect(bundle.loadedWith(...entries)).toContain("shims/image");
      expect(bundle.loadedWith(...entries)).not.toContain(UNPIC_OWNER);
      const packages = bundle.packages(bundle.filesLoadedWith(...entries));
      expect(packages).toContain("react");
      expect(packages.filter((name) => name.includes("unpic"))).toEqual([]);
    }
    // Loaded for an image on an image CDN, by a chunk with nothing else.
    expect(bundle.loadedOnDemandBy(image)).toContain(UNPIC_OWNER);
    const unpic = bundle.chunkOf(UNPIC_OWNER);
    expect(bundle.packages([unpic.fileName])).toContain("unpic");
    expect(unpic.fileName).not.toBe(image.fileName);
    // The browser has its own version of the check.
    expect(bundle.packages()).not.toContain("ipaddr.js");
    expect(bundle.all().map(({ module }) => module)).not.toContain("shims/image-private-ip");
  });

  it("loads the config matchers only for config rewrites, and never with a page", () => {
    const initial = [
      ...bundle.loadedWith(appEntry(), bundle.chunkOf("shims/link")),
      ...bundle.loadedWith(pagesEntry(), page("legacy")),
    ];
    expect(initial).not.toContain("config/config-matchers");
    expect(initial).not.toContain(REWRITE_AWARE_OWNER);

    // Link prefetches and App Router navigation, so nearly every first visit.
    for (const module of ["shims/link", "shims/app-router-navigation"]) {
      const onDemand = bundle.loadedOnDemandBy(bundle.chunkOf(module));
      expect(onDemand.includes(REWRITE_AWARE_OWNER), module).toBe(hasRewrites);
      expect(onDemand.includes("config/config-matchers"), module).toBe(hasRewrites);
    }
    if (hasRewrites) {
      const owner = bundle.loadedWith(bundle.chunkOf(REWRITE_AWARE_OWNER));
      expect(owner).toContain("config/config-matchers");
      expect(owner).not.toContain("shims/router");
    }
  });
});

describe.each([
  { name: "an App and Pages Router app", files: FIXTURE_FILES, extraUrls: [] },
  {
    // No _app either, so the error page is the only module its documents name.
    name: "a Pages Router app",
    files: Object.fromEntries(
      Object.entries(FIXTURE_FILES).filter(
        ([file]) => !file.startsWith("app/") && file !== "pages/_app.tsx",
      ),
    ),
    extraUrls: ["/no-such-page"],
  },
])("built-in error page of $name", ({ files, extraUrls }) => {
  let root = "";
  let bundle: ClientBundle;
  let server: Server | undefined;
  let origin = "";

  beforeAll(async () => {
    root = await createFixture(files);
    bundle = await buildClient(root, {});
    const started = await startProdServer({
      port: 0,
      host: "127.0.0.1",
      outDir: path.join(root, "dist"),
      noCompression: true,
    });
    server = started.server;
    origin = `http://127.0.0.1:${started.port}`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("names every chunk it hydrates with in the HTML, and no other", async () => {
    const chunks = [
      bundle.chunkOf(/virtual:vinext-client-entry$/),
      bundle.chunkOf("shims/error"),
      ...("pages/_app.tsx" in files ? [bundle.chunkOf(/\/pages\/_app\.tsx$/)] : []),
    ];
    // Otherwise the browser finds the page's chunks only once the client entry
    // has run and imports the page: one more round trip before hydration.
    const expected = bundle.filesLoadedWith(...chunks).sort();

    for (const url of ["/product?gone=1", "/product?fail=1", ...extraUrls]) {
      const response = await fetch(origin + url);
      const html = await response.text();
      expect(response.status, url).toBe(url === "/product?fail=1" ? 500 : 404);
      expect(html, url).toContain("next-error-h1");
      const preloaded = Array.from(
        html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g),
        (match) => match[1],
      );
      expect(preloaded.sort(), url).toEqual(expected);
    }
  });
});
