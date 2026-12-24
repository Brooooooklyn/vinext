/**
 * vinext:react-fizz-writer changes how React's edge build of Fizz writes HTML:
 * it joins strings and encodes them once per 16 KB. Every test here renders
 * the same thing with React's file as it is and with the patched one, so
 * unpatched React is the reference for the bytes, the outlined Suspense
 * boundaries, the flushes and the backpressure.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import type * as ReactModule from "react";
import type * as FizzServer from "react-dom/server.edge";
import type * as FizzStatic from "react-dom/static.edge";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createReactFizzWriterPlugin,
  patchReactFizzWriter,
} from "../packages/vinext/src/plugins/react-fizz-writer.js";

const nativeRequire = createRequire(import.meta.url);
const REACT = path.dirname(nativeRequire.resolve("react/package.json"));
const REACT_DOM = path.dirname(nativeRequire.resolve("react-dom/package.json"));
const NEXT = path.dirname(nativeRequire.resolve("next/package.json"));
const FIZZ_FILE = path.join(REACT_DOM, "cjs/react-dom-server.edge.production.js");
const FIZZ_SOURCE = fs.readFileSync(FIZZ_FILE, "utf8");
const PATCHED_SOURCE = patchReactFizzWriter(FIZZ_SOURCE)?.toString() ?? "";

const BUFFER_SIZE = 16_384;

type React = typeof ReactModule;
type Fizz = typeof FizzServer & typeof FizzStatic;
type Controller = ReadableByteStreamController;
type Source = {
  pull(controller: Pick<Controller, "enqueue" | "close" | "error">): void;
  cancel(reason: unknown): void;
};
/** The writer's internals, exported by {@link WRITER_HOOK}. */
type Writer = {
  begin(): void;
  write(destination: { enqueue(chunk: Uint8Array): void }, chunk: string | Uint8Array): void;
  complete(destination: { enqueue(chunk: Uint8Array): void }): void;
  encode(content: string): string | Uint8Array;
  byteLength(chunk: string | Uint8Array): number;
  setPending(text: string): void;
  pending(): string;
};

/** What Fizz did in one go: a flush, or a pull that made it flush. */
type Task = { bytes: Uint8Array; enqueues: number; closed: boolean; desiredSize: number | null };

const WRITER_HOOK = `
exports.writer = {
  begin: function () { currentView = new Uint8Array(4096); writtenBytes = 0; writtenText = ""; },
  write: writeChunk,
  complete: completeWriting,
  encode: stringToChunk,
  byteLength: byteLengthOfChunk,
  setPending: function (text) { writtenText = text; },
  pending: function () { return writtenText; }
};`;

type Instance = {
  React: React;
  fizz: Fizz & { writer: Writer };
  /** Calls of `TextEncoder.encode` since the instance was loaded. */
  encodeCalls(): number;
  /** The tasks of the streams made since the last call. */
  takeTasks(): Task[];
};

/**
 * Loads React's production builds around `fizzSource`, as a Worker bundles
 * them. `react`, `react-dom` and Fizz share state, so each instance gets its
 * own copies.
 */
function loadFizz(fizzSource: string, StreamClass?: unknown): Instance {
  let encodeCalls = 0;
  class CountingTextEncoder extends TextEncoder {
    override encode(input?: string) {
      encodeCalls++;
      return super.encode(input);
    }
  }

  let tasks: Task[] = [];
  let current: { chunks: Uint8Array[]; closed: boolean } | undefined;
  let controller: Controller | undefined;
  // Fizz flushes from a timer or from a pull. Everything it enqueues in one of
  // them reaches the reader at the same time.
  function runTask(callback: () => void) {
    const task = { chunks: [] as Uint8Array[], closed: false };
    current = task;
    try {
      callback();
    } finally {
      current = undefined;
      if (task.chunks.length > 0 || task.closed) {
        tasks.push({
          bytes: Buffer.concat(task.chunks),
          enqueues: task.chunks.length,
          closed: task.closed,
          desiredSize: controller?.desiredSize ?? null,
        });
      }
    }
  }
  // Fizz calls it with `new`, which returns the stream made here.
  function RecordingReadableStream(source: Source, strategy: { highWaterMark: number }) {
    return new ReadableStream(
      {
        type: "bytes",
        pull(streamController) {
          controller = streamController;
          runTask(() => source.pull(recorded(streamController)));
        },
        cancel: (reason) => source.cancel(reason),
      },
      strategy,
    );
  }
  const recordedControllers = new WeakMap<Controller, Pick<Controller, "enqueue" | "close">>();
  function recorded(streamController: Controller) {
    let proxy = recordedControllers.get(streamController);
    if (!proxy) {
      proxy = {
        enqueue(chunk) {
          // Copied first: the stream takes the chunk's buffer.
          current?.chunks.push(Buffer.from(chunk as Uint8Array));
          streamController.enqueue(chunk);
        },
        close() {
          if (current) current.closed = true;
          streamController.close();
        },
      };
      recordedControllers.set(streamController, proxy);
    }
    return proxy as Controller;
  }

  const modules = new Map<string, unknown>();
  function load(file: string, source = fs.readFileSync(file, "utf8")): unknown {
    const loaded = modules.get(file);
    if (loaded) return loaded;
    const module = { exports: {} };
    modules.set(file, module.exports);
    vm.compileFunction(
      source,
      ["module", "exports", "require", "ReadableStream", "TextEncoder", "setTimeout"],
      { filename: file },
    )(
      module,
      module.exports,
      (id: string) => {
        if (id === "react") return load(path.join(REACT, "cjs/react.production.js"));
        if (id === "react-dom") return load(path.join(REACT_DOM, "cjs/react-dom.production.js"));
        return nativeRequire(id);
      },
      StreamClass ?? RecordingReadableStream,
      CountingTextEncoder,
      (callback: () => void, delay?: number) => setTimeout(() => runTask(callback), delay),
    );
    return module.exports;
  }

  const fizz = load(FIZZ_FILE, fizzSource) as Instance["fizz"];
  return {
    fizz,
    React: load(path.join(REACT, "cjs/react.production.js")) as React,
    encodeCalls: () => encodeCalls,
    takeTasks() {
      const taken = tasks;
      tasks = [];
      return taken;
    },
  };
}

const original = loadFizz(FIZZ_SOURCE);
const patched = loadFizz(`${PATCHED_SOURCE}${WRITER_HOOK}`);

type RenderOptions = Parameters<Fizz["renderToReadableStream"]>[1];
type Scenario = (react: React) => ReactModule.ReactNode;

function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function read(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function render(instance: Instance, scenario: Scenario, options?: RenderOptions) {
  const errors: unknown[] = [];
  const stream = await instance.fizz.renderToReadableStream(scenario(instance.React), {
    onError: (error) => void errors.push(error),
    ...options,
  });
  await stream.allReady;
  const bytes = await read(stream);
  expect(errors).toEqual([]);
  return bytes;
}

/** Renders with both files, and returns the bytes once they are the same. */
async function renderBoth(scenario: Scenario, options?: RenderOptions): Promise<Buffer> {
  const expected = await render(original, scenario, options);
  const actual = await render(patched, scenario, options);
  // Compared as strings first, for a readable failure.
  expect(actual.toString("latin1")).toBe(expected.toString("latin1"));
  return actual;
}

const ASCII = "plain text <b> & \"quotes\" 'n' more";
const MULTI_BYTE = "Größe, naïve, Ελληνικά, 日本語, ภาษาไทย, \u0800\u07ff\uffff";
const EMOJI = "👍🏽 👨‍👩‍👧‍👦 🇪🇺 \u{10ffff}";
const LONE = "\udc00start \ud800middle\udfff mid\udbff\ud83d end\ud83d";

/** One element per place where Fizz takes a string from the app. */
function everywhere({ createElement: h }: React, text: string) {
  return h(
    "html",
    { lang: text },
    h("head", null, h("title", null, text), h("meta", { name: text, content: text })),
    h(
      "body",
      { className: text, style: { color: text, "--custom": text } },
      text,
      text,
      h("p", { title: text, "data-x": text }, text, 1, text, h("i", null, text), text),
      h("a", { href: text, download: true }, text),
      h("textarea", { defaultValue: `\n${text}` }),
      h("select", { defaultValue: text }, h("option", null, text), h("option", null, "b")),
      h("input", { defaultValue: text, defaultChecked: true, type: "checkbox" }),
      h("pre", null, `\n${text}`),
      h("div", { dangerouslySetInnerHTML: { __html: text } }),
      h("script", { dangerouslySetInnerHTML: { __html: text } }),
      h("style", null, text),
      h("svg", { xlinkHref: text }, h("title", null, text)),
      h("my-element", { attribute: text }, text),
    ),
  );
}

describe("bytes", () => {
  it("applies to the installed react-dom", () => {
    expect(PATCHED_SOURCE).not.toBe("");
    expect(PATCHED_SOURCE).not.toBe(FIZZ_SOURCE);
  });

  it.each([
    ["ASCII", ASCII],
    ["multi-byte text", MULTI_BYTE],
    ["emoji", EMOJI],
    ["lone surrogates", LONE],
    ["an empty string", ""],
  ])("writes %s as unpatched React does", async (_, text) => {
    const html = await renderBoth((react) => everywhere(react, text), {
      bootstrapScriptContent: `/* ${text} */`,
      bootstrapScripts: [text],
      bootstrapModules: [{ src: text, integrity: text }],
      identifierPrefix: text,
      nonce: text,
    });
    expect(html.byteLength).toBeGreaterThan(200);
  });

  it("keeps the halves of a character apart when they come from two chunks", async () => {
    // The rules of two hoisted styles are written one after the other.
    const html = await renderBoth(({ createElement: h, Fragment }) =>
      h(
        Fragment,
        null,
        h("style", { href: "a", precedence: "x" }, "\ud83d"),
        h("style", { href: "b", precedence: "x" }, "\udc4d"),
        h("style", { href: "c", precedence: "x" }, "👍"),
      ),
    );
    expect(html.toString()).toContain(">\ufffd\ufffd👍</style>");
  });

  it.each([4095, 4096, 4097, 8192, 12_287, 12_288, 16_383, 16_384, 16_385, 20_000, 65_536, 70_001])(
    "writes text of %i characters in every width",
    async (length) => {
      for (const unit of ["a", "é", "日", "👍", "\ud800"]) {
        const text = unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
        await renderBoth(({ createElement: h }) => h("p", null, "x", h("b", null, text), "y"));
      }
    },
  );

  it("writes random documents as unpatched React does", async () => {
    // A fixed seed, so a failure can be reproduced.
    let seed = 20_261_222;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return (seed >>> 8) % max;
    };
    const alphabet = [
      "a",
      "<",
      "&",
      '"',
      "é",
      "߿",
      "ࠀ",
      "日",
      "👍",
      "\ud83d",
      "\udc4d",
      "\0",
      "\n",
    ];
    const text = (max: number) =>
      Array.from({ length: random(max) }, () => alphabet[random(alphabet.length)]).join("");
    type Shape = { text: string; attribute: string; html?: string; children: Shape[] };
    const shape = (depth: number): Shape => ({
      text: text(random(12) === 0 ? 6000 : 40),
      attribute: text(20),
      html: random(4) === 0 ? text(80) : undefined,
      children: depth === 0 ? [] : Array.from({ length: random(6) }, () => shape(depth - 1)),
    });
    const build = ({ createElement: h, Fragment, Suspense }: React, node: Shape, key: number) => {
      if (node.html !== undefined) {
        return h("div", { key, dangerouslySetInnerHTML: { __html: node.html } });
      }
      const children: ReactModule.ReactNode[] = node.children.map((child, index) =>
        build({ createElement: h, Fragment, Suspense } as React, child, index),
      );
      return h(
        node.attribute.length % 3 === 0 ? Suspense : "div",
        node.attribute.length % 3 === 0 ? { key } : ({ key, title: node.attribute } as object),
        node.text,
        ...children,
        node.text,
      );
    };
    let total = 0;
    for (let document = 0; document < 150; document++) {
      const root = shape(4);
      const html = await renderBoth((react) => build(react, root, 0), {
        progressiveChunkSize: 2000,
      });
      total += html.byteLength;
    }
    expect(total).toBeGreaterThan(1_000_000);
  });

  it("prerenders, postpones and resumes as unpatched React does", async () => {
    async function prerenderAndResume(instance: Instance) {
      const { React: react, fizz } = instance;
      const { createElement: h, Suspense, use } = react;
      const abort = new AbortController();
      let dynamic: Promise<string> = new Promise(() => {});
      const Dynamic = () => h("b", null, use(dynamic));
      const tree = () =>
        h(
          "html",
          null,
          h("body", null, MULTI_BYTE, h(Suspense, { fallback: LONE }, h(Dynamic)), EMOJI),
        );
      const prerendering = fizz.prerender(tree(), { signal: abort.signal, onError: () => {} });
      await tick();
      abort.abort("postponed");
      const { prelude, postponed } = await prerendering;
      const shell = await read(prelude);
      expect(postponed).not.toBeNull();
      dynamic = Promise.resolve(EMOJI);
      // As vinext stores it, between the two renders.
      const stored: unknown = JSON.parse(JSON.stringify(postponed));
      const resumed = await fizz.resume(tree(), stored as Parameters<Fizz["resume"]>[1]);
      return [shell.toString("latin1"), (await read(resumed)).toString("latin1")];
    }
    const expected = await prerenderAndResume(original);
    expect(await prerenderAndResume(patched)).toEqual(expected);
    expect(expected[1]).toContain(Buffer.from(EMOJI).toString("latin1"));
  });
});

describe("sizes in bytes", () => {
  it("counts a chunk's UTF-8 bytes", () => {
    const { writer } = patched.fizz;
    for (const text of [
      ASCII,
      MULTI_BYTE,
      EMOJI,
      LONE,
      "",
      "\ud83d",
      "\udc4d\ud83d",
      "é".repeat(4097),
    ]) {
      expect(writer.byteLength(writer.encode(text))).toBe(
        new TextEncoder().encode(text).byteLength,
      );
    }
  });

  // React outlines a boundary over 500 bytes once the page is over
  // progressiveChunkSize. Around both limits, one character decides.
  it.each([
    ["1-byte", "a"],
    ["2-byte", "é"],
    ["3-byte", "日"],
    ["4-byte", "👍"],
    ["lone surrogate", "\ud83d"],
  ])("outlines Suspense boundaries at the same size of %s text", async (_, unit) => {
    const unitBytes = new TextEncoder().encode(unit).byteLength;
    const outlined = async (contentBytes: number, before: number, progressiveChunkSize: number) => {
      const html = await renderBoth(
        ({ createElement: h, Suspense }) =>
          h(
            "div",
            null,
            unit.repeat(before),
            h(Suspense, { fallback: "wait" }, unit.repeat(Math.round(contentBytes / unitBytes))),
          ),
        { progressiveChunkSize },
      );
      return html.includes("$RC(");
    };
    const results: boolean[] = [];
    for (let bytes = 500 - 3 * unitBytes; bytes <= 500 + 3 * unitBytes; bytes += unitBytes) {
      results.push(await outlined(bytes, 0, 100));
    }
    // Inline below the limit and outlined above it, so the limit was crossed.
    expect(results[0]).toBe(false);
    expect(results.at(-1)).toBe(true);

    const total: boolean[] = [];
    for (let before = 0; before <= 24; before++) {
      total.push(await outlined(600, before, 600 + 5 + 12 * unitBytes));
    }
    expect(total[0]).toBe(false);
    expect(total.at(-1)).toBe(true);
  });
});

describe("streaming", () => {
  /** A shell with three boundaries that resolve one after the other. */
  async function streamInSteps(instance: Instance, text: string) {
    const { createElement: h, Suspense, use } = instance.React;
    const parts = Array.from({ length: 3 }, () => deferred());
    const Part = ({ index }: { index: number }) => h("p", null, use(parts[index].promise));
    const stream = await instance.fizz.renderToReadableStream(
      h(
        "html",
        null,
        h(
          "body",
          null,
          h("h1", null, text),
          parts.map((_, index) =>
            h(
              Suspense,
              { key: index, fallback: h("i", null, `wait ${index}`) },
              h(Part, { index }),
            ),
          ),
        ),
      ),
      { onError: (error) => expect.unreachable(String(error)) },
    );
    instance.takeTasks();
    const received: string[] = [];
    let step = 0;
    const steps: string[] = [];
    const reading = (async () => {
      for await (const chunk of stream) received.push(Buffer.from(chunk).toString("latin1"));
    })();
    const settle = async () => {
      for (let turn = 0; turn < 4; turn++) await tick();
      steps.push(received.splice(0).join(""));
    };
    await settle();
    for (const part of parts) {
      part.resolve(`part ${step++} ${text}`);
      await settle();
    }
    await reading;
    return { steps, tasks: instance.takeTasks() };
  }

  it.each([
    ["a small page", MULTI_BYTE],
    ["pages over the buffer's size", `${EMOJI}${"日本語 text ".repeat(3000)}`],
  ])("delivers %s in the same steps", async (_, text) => {
    const expected = await streamInSteps(original, text);
    const actual = await streamInSteps(patched, text);
    expect(actual.steps).toEqual(expected.steps);
    // The shell comes first, without waiting for a boundary or a full buffer.
    expect(actual.steps[0]).toContain("wait 2");
    expect(actual.steps[0]).not.toContain("part 0");
    for (const index of [0, 1, 2]) {
      expect(actual.steps[index + 1]).toContain(`part ${index}`);
      expect(actual.steps[index + 1]).not.toContain(`part ${index + 1}`);
    }
    // And in the same tasks, with the same bytes in each.
    const summary = (tasks: Task[]) =>
      tasks.map(({ bytes, closed }) => ({ html: Buffer.from(bytes).toString("latin1"), closed }));
    expect(summary(actual.tasks)).toEqual(summary(expected.tasks));
    expect(actual.tasks).toHaveLength(4);
  });

  it("keeps the backpressure of unpatched React", async () => {
    async function readSlowly(instance: Instance) {
      const { createElement: h, Suspense, use } = instance.React;
      const late = deferred();
      const Late = () => h("p", null, use(late.promise));
      instance.takeTasks();
      const stream = await instance.fizz.renderToReadableStream(
        h("div", null, "日".repeat(30_000), h(Suspense, null, h(Late))),
      );
      for (let turn = 0; turn < 4; turn++) await tick();
      // Nothing is written before the consumer asks for it.
      expect(instance.takeTasks()).toEqual([]);
      const reader = stream.getReader({ mode: "byob" });
      const chunks: Uint8Array[] = [];
      const readOne = async () => {
        const { value } = await reader.read(new Uint8Array(1000));
        if (value) chunks.push(value);
        return value;
      };
      await readOne();
      // The rest waits in the stream, also what a later flush adds.
      late.resolve("late");
      for (let turn = 0; turn < 4; turn++) await tick();
      const sizes = instance
        .takeTasks()
        .map(({ desiredSize, bytes }) => [bytes.length, desiredSize]);
      while ((await readOne())?.byteLength);
      expect(instance.takeTasks()).toEqual([]);
      return { sizes, html: Buffer.concat(chunks).toString("latin1") };
    }
    const expected = await readSlowly(original);
    const actual = await readSlowly(patched);
    expect(actual).toEqual(expected);
    // Two flushes, and the queue is as many bytes over the limit after each.
    expect(actual.sizes).toHaveLength(2);
    expect(actual.sizes[1][1]).toBeLessThan(-90_000);
  });

  it("never asks the stream for its desiredSize, so there is nothing else to keep", () => {
    expect(FIZZ_SOURCE).not.toContain("desiredSize");
  });

  it("encodes once per buffer, not once per chunk", async () => {
    const table: Scenario = ({ createElement: h }) =>
      h(
        "table",
        null,
        h(
          "tbody",
          null,
          Array.from({ length: 500 }, (_, row) =>
            h(
              "tr",
              { key: row, className: `row-${row}` },
              Array.from({ length: 6 }, (__, cell) => h("td", { key: cell }, `${row}:${cell}`)),
            ),
          ),
        ),
      );
    const calls = async (instance: Instance) => {
      const before = instance.encodeCalls();
      const { byteLength } = await render(instance, table);
      return { calls: instance.encodeCalls() - before, byteLength };
    };
    const before = await calls(original);
    const after = await calls(patched);
    expect(before.calls).toBeGreaterThan(3500);
    expect(after.calls).toBeLessThanOrEqual(Math.ceil(after.byteLength / BUFFER_SIZE));
  });
});

/** Stands in for a stream: tests drive its source and see every enqueue. */
class FakeStream {
  static last: Source | undefined;
  allReady = Promise.resolve();
  constructor(source: Source) {
    FakeStream.last = source;
  }
}

describe("isolation", () => {
  const instance = loadFizz(`${PATCHED_SOURCE}${WRITER_HOOK}`, FakeStream);
  const { React: react, fizz } = instance;
  const { createElement: h, Suspense, use } = react;

  afterEach(() => {
    expect(fizz.writer.pending()).toBe("");
  });

  async function start(tree: ReactModule.ReactNode, options?: RenderOptions): Promise<Source> {
    await fizz.renderToReadableStream(tree, { onError: () => {}, ...options });
    const source = FakeStream.last;
    if (!source) throw new Error("Fizz made no stream");
    return source;
  }

  /** A destination that runs `onEnqueue` before it takes each chunk. */
  function destination(onEnqueue: (index: number) => void = () => {}) {
    const chunks: Buffer[] = [];
    let calls = 0;
    return {
      enqueue(chunk: ArrayBufferView) {
        onEnqueue(calls++);
        chunks.push(Buffer.from(chunk as Uint8Array));
      },
      close() {},
      error() {},
      html: () => Buffer.concat(chunks).toString(),
    };
  }

  const page = (name: string, size = 3000) =>
    h(
      "main",
      null,
      Array.from({ length: size }, (_, index) => h("i", { key: index }, `${name}-${index}`)),
    );

  async function cleanRender() {
    const output = destination();
    (await start(page("CLEAN"))).pull(output);
    return output.html();
  }

  it("drops the text of a render whose stream throws in the middle of a flush", async () => {
    const expected = await cleanRender();
    for (let failAt = 0; failAt < 4; failAt++) {
      const failing = destination((index) => {
        if (index >= failAt) throw new TypeError("Invalid state: Controller is already closed");
      });
      (await start(page("SECRET"))).pull(failing);
      expect(failing.html()).not.toContain("</main>");
      expect(await cleanRender()).toBe(expected);
    }
  });

  it("drops the text of a render that is canceled in the middle of a flush", async () => {
    const expected = await cleanRender();
    let source: Source | undefined;
    const canceled = destination((index) => {
      if (index === 0) return;
      source?.cancel(new Error("The client left"));
      throw new TypeError("Invalid state: Controller is already closed");
    });
    source = await start(page("SECRET"));
    source.pull(canceled);
    expect(canceled.html()).toContain("SECRET-0<");
    expect(await cleanRender()).toBe(expected);
    await tick();
    expect(await cleanRender()).toBe(expected);
  });

  it("keeps a render that is aborted in the middle of a flush to its own stream", async () => {
    const expected = await cleanRender();
    const abort = new AbortController();
    const Never = () => use(new Promise<string>(() => {}));
    const aborted = destination((index) => {
      if (index === 1) abort.abort(new Error("Timeout"));
    });
    const source = await start(
      h("div", null, page("SECRET"), h(Suspense, { fallback: "wait" }, h(Never))),
      { signal: abort.signal },
    );
    source.pull(aborted);
    expect(await cleanRender()).toBe(expected);
    await tick();
    expect(aborted.html()).toContain("SECRET-2999<");
    expect(await cleanRender()).toBe(expected);
  });

  it("starts both parts of a flush with an empty buffer", async () => {
    // Nothing leaves text behind, so put it there: before the flush, and while
    // the first part hands over its last chunk.
    const expected = await cleanRender();
    const source = await start(page("CLEAN"));
    fizz.writer.setPending("SECRET");
    const first = destination();
    source.pull(first);
    expect(first.html()).toBe(expected);

    const small = destination(() => fizz.writer.setPending("SECRET"));
    (await start(h("p", null, "small", h(Suspense, null, "b")))).pull(small);
    expect(small.html()).toBe("<p>small<!--$-->b<!--/$--></p>");
    fizz.writer.setPending("");
  });

  it("does not mix a render that another one's consumer starts during a flush", async () => {
    const expected = await cleanRender();
    // A consumer may be called while Fizz enqueues, and read from the next
    // stream right there. Small, as wide as the view, and over the buffer. A
    // whole document ends its flush with text, which leaves no view behind.
    for (const size of [1, 200, 3000]) {
      const inner = destination();
      const innerSource = await start(h("html", null, h("body", null, page("INNER", size))));
      const outerSource = await start(page("CLEAN"));
      const outer = destination((index) => {
        if (index === 1) innerSource.pull(inner);
      });
      outerSource.pull(outer);
      expect(outer.html()).toBe(expected);
      expect(inner.html()).toContain(`INNER-${size - 1}</i></main></body></html>`);
      expect(inner.html()).not.toContain("CLEAN");
    }
  });

  it.each([
    // Handed over in whole buffers, except for the end.
    ["a page of short texts", () => page("CLEAN")],
    // Encoded when they are created, and handed over one by one.
    ["a page of long texts", () => h("main", null, page("CLEAN", 9), page("é".repeat(5000), 9))],
  ])("keeps a failing render, started while %s flushes, out of it", async (_, tree) => {
    const clean = destination();
    (await start(tree())).pull(clean);
    // The nested render's stream may be gone at its first chunk or at a later
    // one, and what it could not hand over must not end up in the outer page.
    for (const size of [1, 200, 1200, 3000]) {
      for (const failAt of [0, 1]) {
        for (let during = 0; during < 4; during++) {
          const inner = destination((index) => {
            if (index >= failAt) throw new TypeError("Invalid state: Controller is already closed");
          });
          const innerSource = await start(h("html", null, h("body", null, page("SECRET", size))));
          const outer = destination((index) => {
            if (index === during) innerSource.pull(inner);
          });
          (await start(tree())).pull(outer);
          const html = outer.html();
          const nested = `${size} elements, failing at ${failAt}, during ${during}`;
          expect(html.includes("SECRET"), nested).toBe(false);
          expect(html === clean.html(), nested).toBe(true);
        }
      }
    }
  });

  it("reports why a stream failed when a render finished inside the failed enqueue", async () => {
    // React still writes the end tags then, and the nested render left no view.
    const errors: unknown[] = [];
    const innerSource = await start(h("html", null, h("body", null, page("INNER", 1))));
    const inner = destination();
    const closed = new TypeError("Invalid state: Controller is already closed");
    const outer = destination(() => {
      if (inner.html() === "") innerSource.pull(inner);
      throw closed;
    });
    const outerSource = await start(h("html", null, h("body", null, page("SECRET"))), {
      onError: (error) => void errors.push(error),
    });
    outerSource.pull(outer);
    expect(errors).toEqual([closed]);
    expect(inner.html()).toContain("<i>INNER-0</i></main></body></html>");
    expect(outer.html()).toBe("");
  });

  it("does not mix concurrent renders", async () => {
    const alone = new Map<string, string>();
    async function run(instance: Instance, name: string) {
      const { createElement, Suspense: Boundary, use: unwrap } = instance.React;
      const gates = Array.from({ length: 4 }, () => deferred());
      const Part = ({ index }: { index: number }) =>
        createElement("p", null, unwrap(gates[index].promise));
      const stream = await instance.fizz.renderToReadableStream(
        createElement(
          "div",
          null,
          `${name} `.repeat(4000),
          gates.map((_, index) =>
            createElement(
              Boundary,
              { key: index, fallback: `${name} waits` },
              createElement(Part, { index }),
            ),
          ),
        ),
      );
      const reading = read(stream);
      for (const [index, gate] of gates.entries()) {
        await tick();
        gate.resolve(`${name}:${index} `.repeat(3000));
      }
      return (await reading).toString();
    }
    const names = ["ALPHA", "BRAVO", "日本", "👍👍"];
    for (const name of names) alone.set(name, await run(original, name));
    const together = await Promise.all(names.map((name) => run(patched, name)));
    for (const [index, name] of names.entries()) {
      expect(together[index]).toBe(alone.get(name));
      for (const other of names) {
        if (other !== name) expect(together[index]).not.toContain(other);
      }
    }
  });
});

describe("byte chunks", () => {
  const { writer } = patched.fizz;

  it("keeps their order with text, and copies only the small ones", () => {
    const enqueued: Uint8Array[] = [];
    const output = { enqueue: (chunk: Uint8Array) => void enqueued.push(chunk) };
    const large = new Uint8Array(5000).fill(1);
    const small = new Uint8Array(new ArrayBuffer(64), 8, 3).fill(2);
    const expected: Uint8Array[] = [];
    const write = (chunk: string | Uint8Array) => {
      const encoded = typeof chunk === "string" ? writer.encode(chunk) : chunk;
      expected.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk.slice());
      writer.write(output, encoded);
    };
    writer.begin();
    for (const chunk of [
      "héllo ",
      small,
      "👍",
      large,
      "after",
      "x".repeat(5000),
      small,
      small,
      "日".repeat(4096),
      "日".repeat(4096),
      small,
      "y".repeat(4096).concat("z"),
      new Uint8Array(4096).fill(3),
      "\ud83d",
      new Uint8Array(0),
      "end",
    ]) {
      write(chunk);
    }
    writer.complete(output);
    expect(Buffer.concat(enqueued).equals(Buffer.concat(expected))).toBe(true);
    // Passed on as it is, as React does; the small view's buffer stays ours.
    expect(enqueued).toContain(large);
    expect(enqueued.some((chunk) => chunk.buffer === small.buffer)).toBe(false);
    expect(writer.pending()).toBe("");
  });

  it("still refuses a detached buffer", () => {
    const chunk = new Uint8Array(8);
    structuredClone(chunk.buffer, { transfer: [chunk.buffer] });
    writer.begin();
    expect(() => writer.write({ enqueue: () => {} }, chunk)).toThrow(
      "Cannot transport a detached buffer",
    );
  });
});

describe("the build plugin", () => {
  type Handler = (this: unknown, code: string, id: string) => { code: string; map: unknown } | null;

  function createPlugin() {
    const plugin = createReactFizzWriterPlugin();
    const hook = plugin.transform as unknown as { filter: { id: RegExp }; handler: Handler };
    const warn = vi.fn();
    const environment = { mode: "build", config: { build: { sourcemap: true } } };
    return {
      plugin,
      warn,
      filter: hook.filter.id,
      transform: (code: string) => hook.handler.call({ warn, environment }, code, FIZZ_FILE),
    };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("patches the edge production build of server environments only", () => {
    const { plugin, filter } = createPlugin();
    expect(plugin.apply).toBe("build");
    const applies = plugin.applyToEnvironment as (environment: unknown) => boolean;
    expect(applies({ name: "ssr", config: { consumer: "server" } })).toBe(true);
    expect(applies({ name: "client", config: { consumer: "client" } })).toBe(false);
    expect(filter.test(FIZZ_FILE)).toBe(true);
    expect(filter.test(FIZZ_FILE.replaceAll("/", "\\"))).toBe(true);
    for (const other of ["edge.development", "node.production", "browser.production"]) {
      expect(filter.test(FIZZ_FILE.replace("edge.production", other))).toBe(false);
    }
  });

  it("returns the patched code with a source map, and no warning", () => {
    const { transform, warn } = createPlugin();
    const result = transform(FIZZ_SOURCE);
    expect(result?.code).toBe(PATCHED_SOURCE);
    expect(result?.map).toBeTruthy();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does nothing with VINEXT_EXPERIMENT_REACT_WRITER=0", () => {
    vi.stubEnv("VINEXT_EXPERIMENT_REACT_WRITER", "0");
    const { transform, warn } = createPlugin();
    expect(transform(FIZZ_SOURCE)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves changed React code as it is, and warns once", () => {
    const { transform, warn } = createPlugin();
    const canary = fs.readFileSync(
      path.join(NEXT, "dist/compiled/react-dom/cjs/react-dom-server.edge.production.js"),
      "utf8",
    );
    expect(transform(canary)).toBeNull();
    expect(transform(canary)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (source: string) => string]>([
    [
      "a changed writeChunk",
      (s) => s.replace("4096 < chunk.byteLength", "2048 < chunk.byteLength"),
    ],
    [
      "a changed completeWriting",
      (s) => s.replace("(currentView = null)", "(currentView = void 0)"),
    ],
    ["a changed stringToChunk", (s) => s.replace("encode(content)", 'encode("" + content)')],
    ["a flush that starts otherwise", (s) => s.replace("  writtenBytes = 0;\n  try {", "  try {")],
    ["a second place that starts writing", (s) => `${s}currentView = new Uint8Array(4096);\n`],
    [
      "a new use of a chunk's bytes",
      (s) => `${s}function size(chunk) { return chunk.byteLength }\n`,
    ],
    ["a new use of the stream", (s) => `${s}function push(d, c) { d.enqueue(c) }\n`],
    ["a repeated writer", (s) => s + s],
    ["code that is already patched", (s) => patchReactFizzWriter(s)!.toString()],
    ["another file", () => "exports.version = '20.0.0';\n"],
  ])("does not patch %s", (_, change) => {
    const source = change(FIZZ_SOURCE);
    expect(source).not.toBe(FIZZ_SOURCE);
    expect(patchReactFizzWriter(source)).toBeUndefined();
  });
});
