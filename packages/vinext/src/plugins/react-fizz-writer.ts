import MagicString from "magic-string";
import type { Plugin } from "vite";
import { isServerEnvironment } from "./environment.js";
import { magicStringTransformResult, omitUnusedBuildSourcemap } from "./transform-result.js";

/**
 * React's edge build of Fizz, the one that renders on Workers, calls
 * `TextEncoder.encode()` for every attribute and text while it renders,
 * and copies the results into 4 KB views when it flushes. A table of 500 rows
 * and 8 columns makes 13,000 of these native calls, for 9 bytes each. This
 * patch keeps the chunks as strings, as React's Node and Bun builds do, joins
 * them during a flush, and encodes about 16 KB at once.
 *
 * Why a string buffer, and not the Node build's `encodeInto` a view: that is
 * still one native call per chunk, which also allocates a result object and,
 * past the view's start, a subarray. Joining strings stays inside the engine.
 *
 * What has to stay as it was:
 * - The bytes. `encode` turns a lone surrogate into U+FFFD, but two halves
 *   from adjacent chunks would become one character once joined, so a chunk
 *   that starts with a trailing surrogate gets its U+FFFD first. A buffer ends
 *   only between chunks, so it never cuts a character either.
 * - The sizes React decides with whether to outline a Suspense boundary: they
 *   are UTF-8 bytes, so `byteLengthOfChunk` counts them.
 * - The flushes. Everything is handed over by `completeWriting`, before the
 *   flush returns, as before. Only the cuts inside one flush differ: every
 *   16 KB or so, not every 4 KB. The edge build never reads `desiredSize`.
 * - The isolation of renders. A flush is synchronous, and like React's view,
 *   the buffer starts empty where React inlined `beginWriting`. But a consumer
 *   may start another render's flush inside `enqueue`, so the buffer is emptied
 *   before each `enqueue`, and the view is replaced after each one. React does
 *   not replace it after a chunk over 4 KB, which is rare there; here it is how
 *   most text leaves, and a nested flush that failed would leave its last bytes
 *   for the outer page.
 * - Long strings (over one view) are still encoded when they are created and
 *   passed on without a copy: one call for that much text is already cheap.
 *
 * Flight's edge build has the same writer but is left alone. It encodes whole
 * rows (500 calls for that table, 460 bytes each), so there is little to gain.
 * Its text rows start with their length in bytes, it mixes in binary data, and
 * vinext cuts the inline scripts of a large payload between its chunks, so
 * larger ones would change the HTML.
 */

/** Characters after which the joined text is encoded and enqueued. */
const TEXT_BUFFER_SIZE = 16_384;

/** The body of React's `writeChunk`. */
const WRITE_BYTES = `  if (0 === chunk.byteLength) {
    if (supportsArrayBufferDetached && chunk.buffer.detached)
      throw Error(
        "Cannot transport a detached buffer. This usually happens when trying to transport multiple buffer-spanning views on the same underyling buffer. Either reuse the exact same view by identity or copy the underlying buffer manually via \`view.slice()\`."
      );
  } else if (4096 < chunk.byteLength)
    0 < writtenBytes &&
      (destination.enqueue(new Uint8Array(currentView.buffer, 0, writtenBytes)),
      (currentView = new Uint8Array(4096)),
      (writtenBytes = 0)),
      destination.enqueue(chunk);
  else {
    var allowableBytes = currentView.length - writtenBytes;
    allowableBytes < chunk.byteLength &&
      (0 === allowableBytes
        ? destination.enqueue(currentView)
        : (currentView.set(chunk.subarray(0, allowableBytes), writtenBytes),
          destination.enqueue(currentView),
          (chunk = chunk.subarray(allowableBytes))),
      (currentView = new Uint8Array(4096)),
      (writtenBytes = 0));
    currentView.set(chunk, writtenBytes);
    writtenBytes += chunk.byteLength;
  }
}
`;

/**
 * The same, but with a new view after a large chunk too, as after every other
 * `enqueue`: a render nested in it may have left bytes there.
 */
const WRITE_BYTES_ISOLATED = WRITE_BYTES.replace(
  "      destination.enqueue(chunk);\n",
  `      destination.enqueue(chunk),
      (currentView = new Uint8Array(4096)),
      (writtenBytes = 0);
`,
);

const COMPLETE_WRITING = `  currentView &&
    0 < writtenBytes &&
    (destination.enqueue(new Uint8Array(currentView.buffer, 0, writtenBytes)),
    (currentView = null),
    (writtenBytes = 0));
}
`;

/**
 * React's source and what replaces it. Together, the sources hold every line
 * of the file that touches the writer's state or the bytes of a chunk;
 * {@link WRITER_NAME_RE} checks that.
 */
const EDITS: readonly (readonly [source: string, replacement: string])[] = [
  [
    `  currentView = null,
  writtenBytes = 0;
function writeChunk(destination, chunk) {
${WRITE_BYTES}`,
    // React writes the page's end tags even after an `enqueue` that threw. A
    // render nested in that one may have left no view, hence the check in
    // flushWrittenText.
    `  currentView = null,
  writtenBytes = 0,
  writtenText = "";
function writeChunk(destination, chunk) {
  if ("string" === typeof chunk) {
    writtenText += chunk;
    ${TEXT_BUFFER_SIZE} <= writtenText.length && flushWrittenText(destination);
    return;
  }
  "" !== writtenText && flushWrittenText(destination);
${WRITE_BYTES_ISOLATED}function flushWrittenText(destination) {
  var text = writtenText;
  writtenText = "";
  null === currentView &&
    ((currentView = new Uint8Array(4096)), (writtenBytes = 0));
  writeChunk(destination, textEncoder.encode(text));
}
`,
  ],
  [
    `function completeWriting(destination) {
${COMPLETE_WRITING}`,
    `function completeWriting(destination) {
  "" !== writtenText && flushWrittenText(destination);
${COMPLETE_WRITING}`,
  ],
  [
    `var textEncoder = new TextEncoder();
function stringToChunk(content) {
  return textEncoder.encode(content);
}
function stringToPrecomputedChunk(content) {
  return textEncoder.encode(content);
}
function byteLengthOfChunk(chunk) {
  return chunk.byteLength;
}
`,
    `var textEncoder = new TextEncoder();
function stringToChunk(content) {
  if ("string" !== typeof content || 4096 < content.length)
    return textEncoder.encode(content);
  return 56320 === (content.charCodeAt(0) & 64512)
    ? "\\ufffd" + content.slice(1)
    : content;
}
function stringToPrecomputedChunk(content) {
  return stringToChunk(content);
}
function byteLengthOfChunk(chunk) {
  if ("string" !== typeof chunk) return chunk.byteLength;
  for (var byteLength = chunk.length, i = 0; i < chunk.length; i++) {
    var code = chunk.charCodeAt(i);
    127 < code &&
      ((byteLength += 2047 < code ? 2 : 1),
      55296 === (code & 64512) &&
        56320 === (chunk.charCodeAt(i + 1) & 64512) &&
        i++);
  }
  return byteLength;
}
`,
  ],
  // beginWriting(), which React's build inlines at both of its calls.
  [
    `function flushCompletedQueues(request, destination) {
  currentView = new Uint8Array(4096);
  writtenBytes = 0;
`,
    `function flushCompletedQueues(request, destination) {
  currentView = new Uint8Array(4096);
  writtenBytes = 0;
  writtenText = "";
`,
  ],
  [
    `      completeWriting(destination);
      currentView = new Uint8Array(4096);
      writtenBytes = 0;
`,
    `      completeWriting(destination);
      currentView = new Uint8Array(4096);
      writtenBytes = 0;
      writtenText = "";
`,
  ],
  [
    "      segmentByteSize += segment[i].byteLength;\n",
    "      segmentByteSize += byteLengthOfChunk(segment[i]);\n",
  ],
];

/**
 * Names that only the source in {@link EDITS} may use: the writer's state, and
 * what reads a chunk as bytes. Elsewhere they mean that React changed.
 */
const WRITER_NAME_RE =
  /\b(?:currentView|writtenBytes|writtenText|flushWrittenText|textEncoder|TextEncoder|Uint8Array|byteLength|subarray|enqueue)\b/;

/**
 * Patches the source of `react-dom-server.edge.production.js`. Returns
 * `undefined`, to leave it as it is, unless every part is there exactly once
 * and nothing else in the file touches the writer.
 */
export function patchReactFizzWriter(code: string): MagicString | undefined {
  const output = new MagicString(code);
  let rest = code;
  for (const [source, replacement] of EDITS) {
    const start = code.indexOf(source);
    if (start === -1 || code.indexOf(source, start + 1) !== -1) return undefined;
    output.update(start, start + source.length, replacement);
    rest = rest.replace(source, "");
  }
  return WRITER_NAME_RE.test(rest) ? undefined : output;
}

/**
 * Applies {@link patchReactFizzWriter} to production server builds.
 * `VINEXT_EXPERIMENT_REACT_WRITER=0` at build time turns it off.
 */
export function createReactFizzWriterPlugin(): Plugin {
  let warned = false;
  return {
    name: "vinext:react-fizz-writer",
    apply: "build",
    // Before anything rewrites the CommonJS source.
    enforce: "pre",
    // One instance, so one warning, when both the SSR and the RSC environment
    // bundle Fizz.
    sharedDuringBuild: true,
    applyToEnvironment: isServerEnvironment,
    transform: {
      filter: { id: /[\\/]cjs[\\/]react-dom-server\.edge\.production\.js(?:\?|$)/ },
      handler(code) {
        if (process.env.VINEXT_EXPERIMENT_REACT_WRITER === "0") return null;
        const output = patchReactFizzWriter(code);
        if (!output) {
          if (!warned) {
            warned = true;
            this.warn(
              "This version of react-dom writes HTML in a way vinext doesn't know, so its server renderer is bundled without vinext's faster text encoding. The output is the same.",
            );
          }
          return null;
        }
        return omitUnusedBuildSourcemap(this.environment, magicStringTransformResult(output));
      },
    },
  };
}
