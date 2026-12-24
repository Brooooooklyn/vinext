import fs from "node:fs";
import path from "node:path";
import { createBuilder, createLogger, type Plugin } from "vite";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import vinext from "../packages/vinext/src/index.js";
import { createIsolatedFixture, removeIsolatedFixtureSync } from "./helpers.js";

const FIXTURE_SOURCE_DIR = path.resolve(import.meta.dirname, "./fixtures/app-ssr-collection");
const ROUTES = ["/", "/streamed", "/awaited", "/large"];

type Build = { code: string; warnings: string[]; pages: Map<string, string> };

function serverCode(dist: string): string {
  return fs
    .readdirSync(path.join(dist, "server"), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.m?js$/.test(file))
    .map((file) => fs.readFileSync(path.join(dist, "server", file), "utf8"))
    .join("\n");
}

/**
 * Bundles React in the SSR environment, and its edge build, as Workers builds
 * do. For Node, vinext leaves React external.
 */
const bundleEdgeReact: Plugin = {
  name: "test:bundle-edge-react",
  configEnvironment(name, config) {
    if (name !== "ssr") return;
    config.resolve = {
      ...config.resolve,
      conditions: ["module", "edge-light", "production"],
      external: [],
      noExternal: true,
    };
  },
};

/** Stands in for a React release that reads chunks in a new place. */
const changeReact: Plugin = {
  name: "test:change-react",
  enforce: "pre",
  transform: {
    filter: { id: /react-dom-server\.edge\.production\.js$/ },
    handler: (code) => ({
      code: `${code}\nexports.sizeOf = function (chunk) { return chunk.byteLength; };\n`,
      map: null,
    }),
  },
};

/** Builds the fixture with React's edge renderer and fetches its pages. */
async function buildWithEdgeFizz(
  experiment: "0" | undefined,
  plugins: Plugin[] = [],
): Promise<Build> {
  const root = await createIsolatedFixture(FIXTURE_SOURCE_DIR, "vinext-fizz-writer-");
  const warnings: string[] = [];
  const customLogger = createLogger("silent");
  customLogger.warn = (message) => void warnings.push(message);
  const saved = process.env.VINEXT_EXPERIMENT_REACT_WRITER;
  if (experiment === undefined) delete process.env.VINEXT_EXPERIMENT_REACT_WRITER;
  else process.env.VINEXT_EXPERIMENT_REACT_WRITER = experiment;
  try {
    const builder = await createBuilder({
      root,
      configFile: false,
      customLogger,
      logLevel: "warn",
      plugins: [...plugins, vinext({ appDir: root }), bundleEdgeReact],
    });
    await builder.buildApp();

    const { startProdServer } = await import("../packages/vinext/src/server/prod-server.js");
    const { server } = await startProdServer({
      port: 0,
      outDir: path.join(root, "dist"),
      noCompression: true,
    });
    const pages = new Map<string, string>();
    try {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      for (const route of ROUTES) {
        const response = await fetch(`http://127.0.0.1:${port}${route}`);
        expect(response.status).toBe(200);
        pages.set(route, await response.text());
      }
    } finally {
      server.close();
    }
    return { code: serverCode(path.join(root, "dist")), warnings, pages };
  } finally {
    if (saved === undefined) delete process.env.VINEXT_EXPERIMENT_REACT_WRITER;
    else process.env.VINEXT_EXPERIMENT_REACT_WRITER = saved;
    removeIsolatedFixtureSync(root);
  }
}

// What the patch keeps is tested against React's own file in
// tests/react-fizz-writer.test.ts. This checks that a production build bundles
// it, and that whole pages come out the same.
describe("React's edge renderer in a production build", () => {
  let patched: Build;
  let original: Build;
  let changed: Build;

  beforeAll(async () => {
    // One after the other: a process runs one production server at a time.
    patched = await buildWithEdgeFizz(undefined);
    original = await buildWithEdgeFizz("0");
    changed = await buildWithEdgeFizz(undefined, [changeReact]);
  }, 300_000);

  // Minified or not, only the patch compares with its buffer size.
  const BUFFER_CHECK = /\b16_?384\s*<=\s*[\w$]+\.length|[\w$]+\.length\s*>=\s*16_?384\b/;
  // The view of React's writer, to be sure that the edge build is in both.
  const VIEW = /new Uint8Array\([\w$]+\.buffer,\s*0,\s*[\w$]+\)/;

  it("bundles the patched writer, and React's own with the switch off", () => {
    expect(VIEW.test(patched.code)).toBe(true);
    expect(BUFFER_CHECK.test(patched.code)).toBe(true);
    expect(VIEW.test(original.code)).toBe(true);
    expect(BUFFER_CHECK.test(original.code)).toBe(false);
    for (const { warnings } of [patched, original]) {
      expect(warnings.filter((message) => message.includes("react-dom"))).toEqual([]);
    }
  });

  it("leaves a React it doesn't know as it is, with one warning", () => {
    expect(VIEW.test(changed.code)).toBe(true);
    expect(BUFFER_CHECK.test(changed.code)).toBe(false);
    const warnings = changed.warnings.filter((message) => message.includes("react-dom"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("vinext:react-fizz-writer");
  });

  it.each(ROUTES)("serves the same HTML for %s", (route) => {
    // Scripts and links name the build ID, which differs between two builds.
    const content = (build: Build) =>
      build.pages.get(route)?.replaceAll(/<script[\s\S]*?<\/script>|<link[^>]*>/g, "");
    const html = content(patched);
    expect(html).toBe(content(original));
    expect(html).toBe(content(changed));
    expect(html).toContain('<table id="collection">');
    expect(html).toMatch(/<\/body><\/html>$/);
    expect(patched.pages.get(route)).toHaveLength(original.pages.get(route)?.length ?? 0);
  });
});
