import { Buffer, isUtf8 } from "node:buffer";
import {
  createNonceAttribute,
  escapeHtmlAttr,
  htmlTokenListContains,
  safeJsonStringify,
  scriptSafeJsonStringify,
} from "./html.js";
import {
  bytesToBase64,
  concatUint8Arrays,
  RSC_EMBEDDED_BINARY_CHUNK,
  type RscEmbeddedChunk,
} from "./app-rsc-embedded-chunks.js";
import { NAVIGATION_RUNTIME_SYMBOL_DESCRIPTION } from "../client/browser-globals.js";
import { getVinextRscCompatibilityId } from "./app-rsc-cache-busting.js";

// An embedded chunk before it's written: valid UTF-8 stays as bytes.
type PendingChunk = Uint8Array | Exclude<RscEmbeddedChunk, string>;

type RscEmbedTransform = {
  /** UTF-8 bytes of the scripts for the chunks read since the last flush. */
  flush(): Uint8Array | null;
  finalize(): Promise<Uint8Array>;
  /** Resolves when all raw bytes from the embed stream have been read. */
  getRawBuffer(): Promise<ArrayBuffer>;
};

type ReplayableRscEmbedTransform = RscEmbedTransform & {
  /**
   * The embed stream again from its start, for a render that replaces one
   * that already read it, or null once its bytes are released. `keepOpen`
   * leaves it open after the last byte, like a PPR fallback shell's SSR
   * stream, whose omitted references stay suspended.
   */
  replay(options?: { keepOpen?: boolean }): ReadableStream<Uint8Array> | null;
  /**
   * Stop keeping the stream's bytes for replay(), once no render can ask for
   * one. A raw buffer already asked for still gets them all, and a mirror that
   * may still start keeps them until the stream ends: a render that has ended
   * can't make its predicate true anymore.
   */
  endReplays(): void;
};

type RscEmbedTransformOptions = {
  /**
   * Mirror inline Flight chunks into Next.js's `self.__next_f` transport. A
   * function is checked at each flush; once it returns true, the chunks
   * already embedded are mirrored first.
   */
  mirrorNextFlight?: boolean | (() => boolean);
  scriptNonce?: string;
  getInitialNavigationCacheMetadata?: () => InitialNavigationCacheMetadata;
};

type HtmlInsertion = string | (() => string);
type InlineCssManifest = Record<string, string>;
export type InitialNavigationCacheMetadata = {
  kind: "dynamic" | "static";
  dynamicStaleTimeSeconds?: number;
  /**
   * Client reuse bound from the completed render's `cacheLife` — trustworthy
   * because the done-script is emitted only after the full RSC stream drains.
   */
  staleTimeSeconds?: number;
};
type InlineCssRewriteResult = {
  html: string;
  consumedPrependCss: boolean;
};

const RSC_EMBED_TEXT_BATCH_MAX_BYTES = 64 * 1024;

// React's edge renderer schedules render continuations on timer tasks. Dynamic
// SSR must let one such task run before the first stream pull, or fast Suspense
// boundaries can flush fallback HTML that would otherwise resolve in place.
export function waitAtLeastOneReactRenderTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const NAVIGATION_RUNTIME_REFERENCE = `self[Symbol.for(${safeJsonStringify(
  NAVIGATION_RUNTIME_SYMBOL_DESCRIPTION,
)})]`;

export function navigationRuntimeRscBootstrapExpression(): string {
  return `((${NAVIGATION_RUNTIME_REFERENCE}??={bootstrap:{routeManifest:null},functions:{}}).bootstrap.rsc??={rsc:[]})`;
}

export function createNavigationRuntimeRscMetadataScript(
  params: Record<string, string | string[]>,
  nav: { pathname: string; searchParams: [string, string][] },
  dynamicStaleTimeSeconds?: number,
  searchParamsFromBrowser?: boolean,
): string {
  return (
    "Object.assign(" +
    navigationRuntimeRscBootstrapExpression() +
    ",{params:" +
    safeJsonStringify(params) +
    ",nav:" +
    safeJsonStringify(nav) +
    (searchParamsFromBrowser === undefined
      ? ""
      : ",searchParamsFromBrowser:" + safeJsonStringify(searchParamsFromBrowser)) +
    (dynamicStaleTimeSeconds === undefined
      ? ""
      : ",dynamicStaleTimeSeconds:" + safeJsonStringify(dynamicStaleTimeSeconds)) +
    "})"
  );
}

/**
 * The compatibility ID of the server rendering this page. The browser compares
 * RSC responses against it, so it is sent with the page rather than inlined
 * into the client bundle, where a per-build value would rename chunks on every
 * build. Static export skips the check, so its pages omit it.
 */
export function createNavigationRuntimeRscCompatibilityScript(): string {
  const compatibilityId = getVinextRscCompatibilityId();
  if (
    compatibilityId === null ||
    (process.env.NODE_ENV === "production" && process.env.__NEXT_CONFIG_OUTPUT === "export")
  ) {
    return "";
  }
  return (
    "Object.assign(" +
    navigationRuntimeRscBootstrapExpression() +
    ",{compatibilityId:" +
    safeJsonStringify(compatibilityId) +
    "})"
  );
}

/**
 * The query a client page read during SSR, for a render that turned dynamic
 * after its head told the browser to read the query from its own URL.
 */
export function createNavigationRuntimeRenderedSearchScript(search: string): string {
  return (
    "Object.assign(" +
    navigationRuntimeRscBootstrapExpression() +
    ",{renderedSearch:" +
    safeJsonStringify(search) +
    "})"
  );
}

function createNavigationRuntimeRscChunkScript(chunk: RscEmbeddedChunk): string {
  return (
    navigationRuntimeRscBootstrapExpression() + ".rsc.push(" + scriptSafeJsonStringify(chunk) + ")"
  );
}

// Flight text is embedded without decoding it to UTF-16. Its UTF-8 bytes are
// read as a latin1 "byte string" (one char per byte), escaped there and
// written back byte for byte. JSON.stringify only escapes ASCII characters, so
// every multi-byte sequence passes through intact and the result is the UTF-8
// encoding of scriptSafeJsonStringify(decodedText). U+2028 and U+2029 are
// matched as their UTF-8 sequences, E2 80 A8 and E2 80 A9.
const SCRIPT_UNSAFE_BYTE_STRING_RE =
  /<(?=!--|\/?[Ss][Cc][Rr][Ii][Pp][Tt])|\u00e2\u0080[\u00a8\u00a9]/g;
/** The same for safeJsonStringify(decodedText). */
const HTML_UNSAFE_BYTE_STRING_RE = /[<>&]|\u00e2\u0080[\u00a8\u00a9]/g;
const BYTE_STRING_ESCAPES: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u00e2\u0080\u00a8": "\\u2028",
  "\u00e2\u0080\u00a9": "\\u2029",
};

function escapeUnsafeByteString(match: string): string {
  return BYTE_STRING_ESCAPES[match];
}

function bytesToByteString(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
}

const NON_ASCII_RE = /[\u0080-\uffff]/;

function textToByteString(text: string): string {
  return NON_ASCII_RE.test(text) ? Buffer.from(text, "utf8").toString("latin1") : text;
}

function byteStringToBytes(byteString: string): Uint8Array {
  // Unpooled, so a consumer that transfers the chunk's buffer can't detach
  // memory other Buffers share.
  const bytes = Buffer.allocUnsafeSlow(byteString.length);
  bytes.write(byteString, "latin1");
  return bytes;
}

const NAVIGATION_RUNTIME_RSC_PUSH_PREFIX = textToByteString(
  navigationRuntimeRscBootstrapExpression() + ".rsc.push(",
);

/** createNavigationRuntimeRscChunkScript for valid UTF-8 text, as a byte string. */
function createNavigationRuntimeRscTextChunkByteScript(text: Uint8Array): string {
  const json = JSON.stringify(bytesToByteString(text)).replace(
    SCRIPT_UNSAFE_BYTE_STRING_RE,
    escapeUnsafeByteString,
  );
  return NAVIGATION_RUNTIME_RSC_PUSH_PREFIX + json + ")";
}

function createNavigationRuntimeRscDoneScript(metadata?: InitialNavigationCacheMetadata): string {
  const bootstrap = navigationRuntimeRscBootstrapExpression();
  return (
    (metadata === undefined
      ? ""
      : "Object.assign(" +
        bootstrap +
        "," +
        safeJsonStringify({
          initialCacheKind: metadata.kind,
          ...(metadata.dynamicStaleTimeSeconds === undefined
            ? {}
            : { dynamicStaleTimeSeconds: metadata.dynamicStaleTimeSeconds }),
          ...(metadata.staleTimeSeconds === undefined
            ? {}
            : { staleTimeSeconds: metadata.staleTimeSeconds }),
        }) +
        ");") +
    bootstrap +
    ".done=true"
  );
}

function createNextFlightBootstrapScript(): string {
  return "(self.__next_f=self.__next_f||[]).push([0])";
}

/** The script that mirrors a chunk, as a byte string. */
function createNextFlightChunkByteScript(chunk: PendingChunk): string {
  const json =
    chunk instanceof Uint8Array
      ? JSON.stringify([1, bytesToByteString(chunk)]).replace(
          HTML_UNSAFE_BYTE_STRING_RE,
          escapeUnsafeByteString,
        )
      : safeJsonStringify(chunk);
  return "self.__next_f.push(" + json + ")";
}

function createNextFlightCleanupScript(): string {
  return 'self.addEventListener("DOMContentLoaded",()=>{if(self.__next_f?.push===Array.prototype.push)self.__next_f.length=0},{once:true})';
}

// The length of the UTF-8 character a byte starts. Continuation and invalid
// bytes count as one.
function utf8CharacterLength(byte: number): number {
  return byte >= 0xf8 ? 1 : byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
}

// Where a trailing, still incomplete UTF-8 character starts, or the byte length
// if there is none.
function utf8CompleteEnd(bytes: Uint8Array): number {
  const length = bytes.byteLength;
  // A UTF-8 character is at most 4 bytes, so only its last 3 can be missing.
  for (let index = length - 1; index >= 0 && index >= length - 3; index--) {
    const byte = bytes[index];
    if ((byte & 0xc0) === 0x80) continue;
    return index + utf8CharacterLength(byte) > length ? index : length;
  }
  return length;
}

/**
 * Create a helper that progressively embeds RSC chunks as inline <script> tags.
 * The browser entry turns the embedded chunks back into Uint8Array data.
 */
export function createRscEmbedTransform(
  embedStream: ReadableStream<Uint8Array>,
  optionsOrNonce: RscEmbedTransformOptions | string = {},
): ReplayableRscEmbedTransform {
  const options =
    typeof optionsOrNonce === "string" ? { scriptNonce: optionsOrNonce } : optionsOrNonce;
  const reader = embedStream.getReader();
  // Valid UTF-8 stays as bytes; the rest is already base64 chunks.
  let pendingChunks: PendingChunk[] = [];
  // How many raw chunks pendingChunks were decoded from.
  let pendingRawChunkCount = 0;
  const rawChunks: Uint8Array[] = [];
  // How many of rawChunks have been embedded, to replay them into a mirror
  // that starts mid-stream.
  let embeddedRawChunkCount = 0;
  let rawBufferRequested = false;
  let rawBufferTaken = false;
  let rawChunksReleased = false;
  let replaysEnded = false;
  let finalized = false;
  let reading = false;
  let readDone = false;
  let readError: { error: unknown } | null = null;
  const replays: { controller: ReadableStreamDefaultController<Uint8Array>; keepOpen: boolean }[] =
    [];
  let mirroredNextFlightBootstrap = false;
  const nonceAttribute = textToByteString(createNonceAttribute(options.scriptNonce));

  function toBinaryChunk(bytes: Uint8Array): Exclude<RscEmbeddedChunk, string> {
    return [RSC_EMBEDDED_BINARY_CHUNK, bytesToBase64(bytes)];
  }

  function splitChunk(bytes: Uint8Array, chunks: PendingChunk[]): void {
    if (isUtf8(bytes)) {
      chunks.push(bytes);
      return;
    }
    // The chunk holds the body of a binary row, usually among text rows. A
    // newline is never part of a multi-byte character, so check line by line
    // and base64 only the lines that aren't text.
    const pushRange = (start: number, end: number, text: boolean): void => {
      const range = bytes.subarray(start, end);
      chunks.push(text ? range : toBinaryChunk(range));
    };
    let rangeStart = 0;
    let rangeIsText = false;
    let start = 0;
    while (start < bytes.byteLength) {
      const newline = bytes.indexOf(0x0a, start);
      const end = newline === -1 ? bytes.byteLength : newline + 1;
      const isText = isUtf8(bytes.subarray(start, end));
      if (start > rangeStart && isText !== rangeIsText) {
        pushRange(rangeStart, start, rangeIsText);
        rangeStart = start;
      }
      rangeIsText = isText;
      start = end;
    }
    pushRange(rangeStart, bytes.byteLength, rangeIsText);
  }

  /**
   * React cuts its output into fixed-size chunks wherever they fall, even
   * inside a character, so a chunk's last incomplete character is decoded with
   * the next chunk, which React writes in the same flush. Bytes are never held
   * past an embed flush, though: they may be the end of a binary row, which the
   * browser needs before React writes anything else. They're embedded as
   * binary then, and so are the bytes that complete them.
   */
  function createChunkDecoder() {
    let carry: Uint8Array | null = null;
    let missing = 0;
    return {
      decode(raw: Uint8Array, chunks: PendingChunk[]): void {
        let bytes = raw;
        if (missing > 0) {
          let count = 0;
          while (count < missing && count < bytes.byteLength && (bytes[count] & 0xc0) === 0x80) {
            count++;
          }
          missing = 0;
          if (count > 0) {
            chunks.push(toBinaryChunk(bytes.subarray(0, count)));
            bytes = bytes.subarray(count);
          }
        }
        if (carry) {
          bytes = concatUint8Arrays([carry, bytes]);
          carry = null;
        }
        const end = utf8CompleteEnd(bytes);
        if (end < bytes.byteLength) {
          carry = bytes.slice(end);
          bytes = bytes.subarray(0, end);
        }
        if (bytes.byteLength > 0) splitChunk(bytes, chunks);
      },
      flush(chunks: PendingChunk[]): void {
        if (!carry) return;
        chunks.push(toBinaryChunk(carry));
        missing = utf8CharacterLength(carry[0]) - carry.byteLength;
        carry = null;
      },
    };
  }
  const chunkDecoder = createChunkDecoder();

  function inlineScript(byteScript: string): string {
    return "<script" + nonceAttribute + ">" + byteScript + "</script>";
  }

  // getRawBuffer() keeps its own copy, but a mirror that may still start
  // replays rawChunks, so they're released only once it can't.
  function releaseRawChunks(): void {
    const mirror = options.mirrorNextFlight;
    const mayStartMirror =
      typeof mirror === "function" &&
      !mirroredNextFlightBootstrap &&
      !finalized &&
      !(replaysEnded && readDone && !mirror());
    if ((rawBufferTaken || (replaysEnded && !rawBufferRequested)) && !mayStartMirror) {
      rawChunks.length = 0;
      rawChunksReleased = true;
    }
  }

  /** The mirror's opening scripts, as a byte string. */
  function startNextFlightMirror(): string {
    if (mirroredNextFlightBootstrap) return "";
    const mirror = options.mirrorNextFlight;
    if (mirror !== true && (typeof mirror !== "function" || rawChunksReleased || !mirror())) {
      return "";
    }
    mirroredNextFlightBootstrap = true;
    let scripts =
      inlineScript(createNextFlightBootstrapScript()) +
      inlineScript(createNextFlightCleanupScript());
    const embeddedChunks: PendingChunk[] = [];
    const replayDecoder = createChunkDecoder();
    for (let index = 0; index < embeddedRawChunkCount; index++) {
      replayDecoder.decode(rawChunks[index], embeddedChunks);
    }
    replayDecoder.flush(embeddedChunks);
    for (const chunk of embeddedChunks) {
      scripts += inlineScript(createNextFlightChunkByteScript(chunk));
    }
    releaseRawChunks();
    return scripts;
  }

  async function pumpReader(): Promise<void> {
    if (reading) return;
    reading = true;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        if (!rawChunksReleased) rawChunks.push(result.value);
        for (const replay of replays) replay.controller.enqueue(result.value);
        chunkDecoder.decode(result.value, pendingChunks);
        pendingRawChunkCount++;
      }
      readDone = true;
      for (const replay of replays.splice(0)) {
        if (!replay.keepOpen) replay.controller.close();
      }
      releaseRawChunks();
    } catch (error) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[vinext] RSC embed stream read error:", error);
      }
      readError = { error };
      for (const replay of replays.splice(0)) replay.controller.error(error);
      throw error;
    } finally {
      reading = false;
    }
  }

  const pumpPromise = pumpReader();

  /** Scripts for the chunks read since the last flush, as a byte string. */
  function flushByteScripts(): string {
    chunkDecoder.flush(pendingChunks);
    if (pendingChunks.length === 0) return "";

    const mirrorScripts = startNextFlightMirror();
    const chunks = pendingChunks;
    pendingChunks = [];
    embeddedRawChunkCount += pendingRawChunkCount;
    pendingRawChunkCount = 0;

    // React commonly emits one small Flight row per byte chunk. Embedding
    // each row in its own script makes large trees pay for thousands of
    // script wrappers, JSON serializations, and browser script executions.
    // Coalesce adjacent text here while preserving binary chunk boundaries.
    let scripts = mirrorScripts;
    let textChunks: Uint8Array[] = [];
    let textBytes = 0;
    const flushTextChunks = (): void => {
      if (textChunks.length === 0) return;
      const text = textChunks.length === 1 ? textChunks[0] : concatUint8Arrays(textChunks);
      textChunks = [];
      textBytes = 0;
      scripts += inlineScript(createNavigationRuntimeRscTextChunkByteScript(text));
      if (mirroredNextFlightBootstrap) {
        scripts += inlineScript(createNextFlightChunkByteScript(text));
      }
    };
    for (const chunk of chunks) {
      if (chunk instanceof Uint8Array) {
        // Flush only between text chunks, which each end on a whole
        // character, so a batch never splits one. A single unusually large
        // chunk is no larger than the script vinext emitted before batching.
        if (textBytes > 0 && textBytes + chunk.byteLength > RSC_EMBED_TEXT_BATCH_MAX_BYTES) {
          flushTextChunks();
        }
        textChunks.push(chunk);
        textBytes += chunk.byteLength;
      } else {
        flushTextChunks();
        scripts += inlineScript(textToByteString(createNavigationRuntimeRscChunkScript(chunk)));
        if (mirroredNextFlightBootstrap) {
          scripts += inlineScript(createNextFlightChunkByteScript(chunk));
        }
      }
    }
    flushTextChunks();
    return scripts;
  }

  return {
    flush(): Uint8Array | null {
      const scripts = flushByteScripts();
      return scripts ? byteStringToBytes(scripts) : null;
    },

    async finalize(): Promise<Uint8Array> {
      await pumpPromise;
      let scripts = flushByteScripts();
      scripts += startNextFlightMirror();
      finalized = true;
      releaseRawChunks();
      scripts += inlineScript(
        textToByteString(
          createNavigationRuntimeRscDoneScript(options.getInitialNavigationCacheMetadata?.()),
        ),
      );
      return byteStringToBytes(scripts);
    },

    async getRawBuffer(): Promise<ArrayBuffer> {
      // The cache stores this buffer, so it's never one with bytes missing.
      if (rawChunksReleased) throw new Error("[vinext] The RSC stream's bytes were released");
      rawBufferRequested = true;
      await pumpPromise;
      const buffer = concatUint8Arrays(rawChunks);
      rawBufferTaken = true;
      releaseRawChunks();
      return buffer.buffer;
    },

    replay(replayOptions): ReadableStream<Uint8Array> | null {
      if (rawChunksReleased) return null;
      const keepOpen = replayOptions?.keepOpen === true;
      let replay: (typeof replays)[number] | undefined;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of rawChunks) controller.enqueue(chunk);
          if (readError) controller.error(readError.error);
          else if (readDone) {
            if (!keepOpen) controller.close();
          } else {
            replay = { controller, keepOpen };
            replays.push(replay);
          }
        },
        cancel() {
          const index = replay ? replays.indexOf(replay) : -1;
          if (index !== -1) replays.splice(index, 1);
        },
      });
    },

    endReplays(): void {
      replaysEnded = true;
      releaseRawChunks();
    },
  };
}

// These `g`-flag regexes carry mutable `lastIndex` state. Every consumer below
// resets `lastIndex` before use, which is safe only because they run to
// completion synchronously within a single call. They must not be shared across
// concurrent/interleaved call paths.
const LINK_TAG_RE = /<link\b[^>]*>/gi;
const HTML_REWRITE_EXCLUDED_REGION_RE =
  /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const HTML_REWRITE_EXCLUDED_REGION_START_RE = /<!--|<(script|style|textarea|title)\b[^>]*>/gi;

// Pre-compiled close-tag regexes for the four tags captured by
// HTML_REWRITE_EXCLUDED_REGION_START_RE. `match[1]` is always one of these
// four names (lowercased below), so the lookup always hits. `i`-only flags —
// no `lastIndex` state — safe to share across concurrent requests/chunks.
const CLOSE_TAG_RES: Record<string, RegExp> = {
  script: /<\/script\s*>/i,
  style: /<\/style\s*>/i,
  textarea: /<\/textarea\s*>/i,
  title: /<\/title\s*>/i,
};

function getHtmlAttribute(tag: string, name: string): string | null {
  const attrRe = /\s([^\s"'=<>`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRe.exec(tag)) !== null) {
    if (match[1]?.toLowerCase() !== name.toLowerCase()) continue;
    return match[2] ?? match[3] ?? match[4] ?? "";
  }

  return null;
}

function htmlAttributeHasToken(tag: string, name: string, token: string): boolean {
  return htmlTokenListContains(getHtmlAttribute(tag, name), token);
}

export function getInlineCss(manifest: InlineCssManifest, href: string): string | null {
  if (Object.prototype.hasOwnProperty.call(manifest, href)) {
    return manifest[href] ?? "";
  }

  try {
    const pathname = new URL(href).pathname;
    if (Object.prototype.hasOwnProperty.call(manifest, pathname)) {
      return manifest[pathname] ?? "";
    }
  } catch {
    // Relative asset URLs are looked up by their emitted href.
  }

  return null;
}

// Module-level regex; consumers reset `lastIndex` before each scan. Same
// shared-state constraint as the other `g`-flag regexes above.
const TRAILING_LINK_OPEN_RE = /<link/gi;

function splitTrailingIncompleteLinkTag(html: string): { complete: string; trailing: string } {
  // Scan forward to find the last `<link` opening without allocating a
  // lowercased copy of `html` — this runs on every flush of the streaming
  // hot path, and `html` can be tens of KB.
  TRAILING_LINK_OPEN_RE.lastIndex = 0;
  let lastIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = TRAILING_LINK_OPEN_RE.exec(html)) !== null) {
    lastIndex = match.index;
  }
  if (lastIndex === -1) return { complete: html, trailing: "" };
  const close = html.indexOf(">", lastIndex);
  if (close !== -1) return { complete: html, trailing: "" };
  return {
    complete: html.slice(0, lastIndex),
    trailing: html.slice(lastIndex),
  };
}

function findTrailingOpenHtmlRewriteExcludedRegionStart(html: string): number | null {
  let match: RegExpExecArray | null;

  HTML_REWRITE_EXCLUDED_REGION_START_RE.lastIndex = 0;
  while ((match = HTML_REWRITE_EXCLUDED_REGION_START_RE.exec(html)) !== null) {
    const start = match.index;
    if (match[0] === "<!--") {
      const close = html.indexOf("-->", HTML_REWRITE_EXCLUDED_REGION_START_RE.lastIndex);
      if (close === -1) return start;
      HTML_REWRITE_EXCLUDED_REGION_START_RE.lastIndex = close + 3;
      continue;
    }

    const tagName = match[1]?.toLowerCase();
    if (!tagName) continue;

    const closeTagRe = CLOSE_TAG_RES[tagName];
    if (!closeTagRe) continue;
    const close = closeTagRe.exec(html.slice(HTML_REWRITE_EXCLUDED_REGION_START_RE.lastIndex));
    if (!close) return start;
    HTML_REWRITE_EXCLUDED_REGION_START_RE.lastIndex += close.index + close[0].length;
  }

  return null;
}

function splitTrailingInlineCssRewriteBoundary(html: string): {
  complete: string;
  trailing: string;
} {
  const linkSplit = splitTrailingIncompleteLinkTag(html);
  const incompleteLinkStart = linkSplit.trailing ? linkSplit.complete.length : null;
  const openRegionStart = findTrailingOpenHtmlRewriteExcludedRegionStart(html);
  const trailingStart =
    incompleteLinkStart === null
      ? openRegionStart
      : openRegionStart === null
        ? incompleteLinkStart
        : Math.min(incompleteLinkStart, openRegionStart);

  if (trailingStart === null) return { complete: html, trailing: "" };

  return {
    complete: html.slice(0, trailingStart),
    trailing: html.slice(trailingStart),
  };
}

function escapeStyleText(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

const CSS_PREPEND_UNSAFE_PREAMBLE_RE =
  /^\uFEFF?(?:\s|\/\*[\s\S]*?\*\/)*@(charset|import|layer|namespace)\b/i;

function canPrependCss(css: string): boolean {
  return !CSS_PREPEND_UNSAFE_PREAMBLE_RE.test(css);
}

function replaceLinkTags(html: string, replaceLinkTag: (tag: string) => string): string {
  LINK_TAG_RE.lastIndex = 0;
  return html.replace(LINK_TAG_RE, replaceLinkTag);
}

function replaceLinkTagsOutsideRawText(
  html: string,
  replaceLinkTag: (tag: string) => string,
): string {
  let rewritten = "";
  let cursor = 0;
  let match: RegExpExecArray | null;

  HTML_REWRITE_EXCLUDED_REGION_RE.lastIndex = 0;
  while ((match = HTML_REWRITE_EXCLUDED_REGION_RE.exec(html)) !== null) {
    rewritten += replaceLinkTags(html.slice(cursor, match.index), replaceLinkTag);
    rewritten += match[0];
    cursor = match.index + match[0].length;
  }

  const tail = html.slice(cursor);
  const openRegionStart = findTrailingOpenHtmlRewriteExcludedRegionStart(tail);
  if (openRegionStart === null) {
    return rewritten + replaceLinkTags(tail, replaceLinkTag);
  }

  return (
    rewritten +
    replaceLinkTags(tail.slice(0, openRegionStart), replaceLinkTag) +
    tail.slice(openRegionStart)
  );
}

export function rewriteInlineCssStylesheetLinks(
  html: string,
  inlineCssManifest: InlineCssManifest | undefined,
  prependCss: string,
  ssrScriptNonce: string | undefined,
): InlineCssRewriteResult {
  if (!inlineCssManifest || Object.keys(inlineCssManifest).length === 0) {
    return { html, consumedPrependCss: false };
  }
  let consumedPrependCss = false;

  const rewritten = replaceLinkTagsOutsideRawText(html, (tag) => {
    if (!htmlAttributeHasToken(tag, "rel", "stylesheet")) return tag;

    const href = getHtmlAttribute(tag, "href");
    const precedence =
      getHtmlAttribute(tag, "data-precedence") ?? getHtmlAttribute(tag, "precedence");
    if (!href || !precedence) return tag;

    const css = getInlineCss(inlineCssManifest, href);
    if (css === null) return tag;

    // Prefer the link's own nonce if Fizz emitted one; otherwise fall back to
    // the SSR-time script/style nonce so sites with CSP `style-src 'nonce-…'`
    // policies don't block the inlined `<style>` block. The `<link>` tag this
    // replaces wasn't subject to inline-style CSP, but the new `<style>` is.
    const linkNonce = getHtmlAttribute(tag, "nonce");
    const effectiveNonce = linkNonce ?? ssrScriptNonce;
    const nonceAttr = effectiveNonce ? ` nonce="${escapeHtmlAttr(effectiveNonce)}"` : "";
    const shouldPrependCss = !consumedPrependCss && prependCss.length > 0 && canPrependCss(css);
    const cssPrefix = shouldPrependCss ? `${prependCss}\n` : "";
    consumedPrependCss ||= cssPrefix.length > 0;

    return (
      `<style data-vinext-inline-css${nonceAttr}` +
      ` data-precedence="${escapeHtmlAttr(precedence)}"` +
      ` data-href="${escapeHtmlAttr(href)}">` +
      `${escapeStyleText(cssPrefix + css)}</style>`
    );
  });

  return { html: rewritten, consumedPrependCss };
}

/**
 * A stylesheet an App Router render preinitializes before its payload, under
 * the precedence plugin-rsc links server components' CSS with (it links
 * client components' under "vite-rsc/client-reference"). React orders
 * precedences as it first sees them, so this puts the layouts' CSS ahead of
 * their client components', as Next.js links a root layout's CSS first.
 * Without it, a client reference the payload passes as a prop, such as a
 * segment's error.js, would come first: the Flight client reads it as it
 * decodes the row, before the layouts' links render, and plugin-rsc links its
 * stylesheets then.
 */
export const STYLESHEET_PRECEDENCE_ANCHOR = {
  // Fetches nothing should a document keep it.
  href: "data:,vinext-stylesheet-precedence",
  precedence: "vite-rsc/importer-resources",
} as const;

// The link Fizz writes for it in the head, which the transform drops.
const STYLESHEET_PRECEDENCE_ANCHOR_HTML = `<link rel="stylesheet" href="${STYLESHEET_PRECEDENCE_ANCHOR.href}" data-precedence="${STYLESHEET_PRECEDENCE_ANCHOR.precedence}"/>`;
// The preload Fizz lists for it in its early Link header while the shell is
// still pending.
const STYLESHEET_PRECEDENCE_ANCHOR_LINK = `<${STYLESHEET_PRECEDENCE_ANCHOR.href}>; rel=preload; as="style"`;

/**
 * Fizz's Link header without STYLESHEET_PRECEDENCE_ANCHOR's preload.
 *
 * The anchor's preload counts against Fizz's `maxHeadersLength` like any
 * stylesheet's. Fizz has one budget for all of its hints, and leaves a hint
 * out of the document once it lists it in the header, so room added for the
 * anchor would go to preconnect, font and image hints first, which it admits
 * during the render, and cutting the header back would lose them.
 */
export function removeStylesheetPrecedenceAnchorLink(link: string): string {
  if (!link.includes(STYLESHEET_PRECEDENCE_ANCHOR_LINK)) return link;
  return link
    .split(", ")
    .filter((entry) => entry.length > 0 && entry !== STYLESHEET_PRECEDENCE_ANCHOR_LINK)
    .join(", ");
}

/**
 * Match the `<head ...>` opening tag in a chunk. Matches both bare `<head>`
 * and `<head class="foo">` shapes. Used to splice HTML immediately after the
 * opening tag so injected content runs before any React-emitted resource
 * hints (stylesheets, modulepreloads) that React Float hoists into `<head>`.
 */
const HEAD_OPEN_RE = /<head\b[^>]*>/;

/**
 * Final closing tags of the streamed HTML document. We track this suffix
 * separately so we can move it to the very end of the stream — trailing flight
 * chunks and preinit scripts emitted by `rscEmbed.finalize()` are appended in
 * `flush()`, which would otherwise land them after `</body></html>` and break
 * any consumer that asserts the document terminates with a well-formed close.
 *
 * Ported from Next.js: packages/next/src/server/stream-utils/node-web-streams-helper.ts
 * https://github.com/vercel/next.js/blob/canary/packages/next/src/server/stream-utils/node-web-streams-helper.ts
 * (see `createMoveSuffixStream` and `CLOSE_TAG`)
 */
const DOCUMENT_CLOSE_SUFFIX = "</body></html>";

const encoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Join a stream's chunks, batch by batch, into the bytes that decoding and
 * encoding them would give: no byte order mark at the start, U+FFFD for what
 * isn't UTF-8, and whole characters only. HTML nearly always is like that
 * already and is returned as it is: on workerd, TextDecoder takes about 40 µs
 * for 4 KB with a character that isn't ASCII.
 */
function createUtf8BatchReader(): (chunks: readonly Uint8Array[], final: boolean) => Uint8Array {
  let decoder: TextDecoder | null = null;
  let atStart = true;
  return (chunks, final) => {
    let bytes = chunks.length === 1 ? chunks[0] : concatUint8Arrays(chunks);
    if (decoder || !isUtf8(bytes)) {
      // Invalid, or a character that the next batch completes. React ends each
      // flush on a whole character, so this is rare enough to stay with it.
      decoder ??= new TextDecoder("utf-8", { ignoreBOM: true });
      bytes = encoder.encode(decoder.decode(bytes, { stream: !final }));
    }
    if (atStart && bytes.byteLength > 0) {
      atStart = false;
      if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3);
    }
    return bytes;
  };
}

/**
 * Create the tick-buffered HTML transform that injects RSC scripts between
 * React Fizz flush cycles without corrupting split HTML chunks.
 *
 * Two insertion points are supported in tandem:
 *
 *  - `injectHTML` is emitted immediately before `</head>`. This is where the
 *    bulk of vinext's head additions live (RSC navigation runtime metadata,
 *    bootstrap modulepreload, server-inserted HTML, font preloads, etc.).
 *  - `injectAfterHeadOpenHTML` is emitted immediately after the `<head ...>`
 *    opening tag so the content runs before any React-emitted resource
 *    hints. This is where inline `<Script strategy="beforeInteractive">`
 *    captures land so the no-flash dark-mode pattern works.
 *
 * Fallback behaviour differs by insertion point:
 *
 *  - `injectHTML` is emitted at end-of-stream by the `flush` handler when no
 *    chunk ever contained `</head>` — callers still see the payload on
 *    highly fragmented streams (just at the end of the body rather than in
 *    the head).
 *  - `injectAfterHeadOpenHTML` is silently dropped when `<head ...>` is not
 *    found in a discoverable chunk. Emitting it at end-of-stream would put
 *    it after the document body, defeating the point — the splice has to
 *    happen before resource hints to be useful, so the safer behaviour is
 *    to no-op and let the user-rendered Script (in its source-order
 *    position) ship as-is.
 */
export function createTickBufferedTransform(
  rscEmbed: RscEmbedTransform,
  injectHTML: HtmlInsertion = "",
  injectAfterHeadOpenHTML: HtmlInsertion = "",
  inlineCssManifest?: InlineCssManifest,
  inlineCssPrependCss = "",
  inlineCssPrependFallbackHTML = "",
  inlineCssScriptNonce?: string,
): TransformStream<Uint8Array, Uint8Array> {
  const insertsPerFlush = typeof injectHTML === "function";
  let injected = false;
  let preHeadInjected = false;
  let suffixStripped = false;
  let precedenceAnchorStripped = false;
  let buffered: Uint8Array[] = [];
  const readUtf8Batch = createUtf8BatchReader();
  // Text held back for the next batch, with inline CSS only.
  let pendingHtml = "";
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  // Computed once at transform creation: every flush is a hot path, so we
  // avoid re-running Object.keys() on the manifest per chunk. Gates both the
  // split-link boundary buffering and the inline-css link rewrite below.
  const hasInlineCssManifest =
    inlineCssManifest !== undefined && Object.keys(inlineCssManifest).length > 0;

  const readInsertion = (): string =>
    typeof injectHTML === "function" ? injectHTML() : injectHTML;
  const readPreHeadInsertion = (): string =>
    typeof injectAfterHeadOpenHTML === "function"
      ? injectAfterHeadOpenHTML()
      : injectAfterHeadOpenHTML;
  const readInlineCssPrependFallback = (): string => {
    if (!inlineCssPrependCss || !inlineCssPrependFallbackHTML) return "";
    inlineCssPrependCss = "";
    return inlineCssPrependFallbackHTML;
  };
  const emitInsertion = (controller: TransformStreamDefaultController<Uint8Array>): void => {
    const insertion = readInlineCssPrependFallback() + readInsertion();
    if (insertion) {
      controller.enqueue(encoder.encode(insertion));
    }
  };

  const flushBuffered = (
    controller: TransformStreamDefaultController<Uint8Array>,
    final = false,
  ): void => {
    const bytes = readUtf8Batch(buffered, final);
    buffered = [];

    // The batch as a byte string, like the Flight text above. The markup
    // searched for is ASCII, whose bytes never occur inside another character.
    // Only the inline CSS rewrite below needs the text itself.
    let html: string;
    if (hasInlineCssManifest) {
      const text = pendingHtml + textDecoder.decode(bytes);
      const split = final
        ? { complete: text, trailing: "" }
        : splitTrailingInlineCssRewriteBoundary(text);
      pendingHtml = split.trailing;
      html = split.complete;
    } else {
      html = bytesToByteString(bytes);
    }
    if (!html) return;

    if (injected && insertsPerFlush) {
      // Emit newly collected server-inserted HTML before the next Fizz HTML
      // batch so CSS-in-JS styles precede the elements they style.
      emitInsertion(controller);
    }

    // The length of the end of `html` that no edit has reached. It is also the
    // end of `bytes`, which is forwarded instead of encoding it again.
    let unchangedLength = html.length;
    const replaceHtml = (from: number, to: number, replacement: string): void => {
      unchangedLength = Math.min(unchangedLength, html.length - to);
      html = html.slice(0, from) + replacement + html.slice(to);
    };
    const enqueueHtml = (from: number, to: number): void => {
      const unchangedStart = Math.max(from, Math.min(to, html.length - unchangedLength));
      if (from < unchangedStart) {
        controller.enqueue(byteStringToBytes(html.slice(from, unchangedStart)));
      }
      if (unchangedStart < to) {
        const byteOffset = bytes.byteLength - html.length;
        controller.enqueue(bytes.subarray(byteOffset + unchangedStart, byteOffset + to));
      }
    };

    if (!precedenceAnchorStripped) {
      const anchorStart = html.indexOf(STYLESHEET_PRECEDENCE_ANCHOR_HTML);
      if (anchorStart !== -1) {
        precedenceAnchorStripped = true;
        replaceHtml(anchorStart, anchorStart + STYLESHEET_PRECEDENCE_ANCHOR_HTML.length, "");
      }
    }

    if (hasInlineCssManifest) {
      const inlineCssResult = rewriteInlineCssStylesheetLinks(
        html,
        inlineCssManifest,
        inlineCssPrependCss,
        inlineCssScriptNonce,
      );
      if (inlineCssResult.consumedPrependCss) {
        inlineCssPrependCss = "";
      }
      html = textToByteString(inlineCssResult.html);
      unchangedLength = 0;
    }

    // Splice the pre-head insertion (typically captured beforeInteractive
    // inline scripts) immediately after the `<head ...>` opening tag.
    //
    // NOTE: This only works when `<head ...>` lies fully inside the current
    // tick-buffered batch. We deliberately avoid retaining arbitrary output
    // until a future chunk completes `<head ...>`, which would delay TTFB and
    // complicate the `</head>` injection below. In practice React Fizz emits
    // the opening shell as a single batch.
    if (!preHeadInjected) {
      const insertion = readPreHeadInsertion();
      const match = insertion ? HEAD_OPEN_RE.exec(html) : null;
      if (match) {
        const insertAt = match.index + match[0].length;
        replaceHtml(insertAt, insertAt, textToByteString(insertion));
        preHeadInjected = true;
      }
    }

    let start = 0;
    if (!injected) {
      const headEnd = html.indexOf("</head>");
      if (headEnd !== -1) {
        const insertion = readInlineCssPrependFallback() + readInsertion();
        controller.enqueue(byteStringToBytes(html.slice(0, headEnd) + textToByteString(insertion)));
        injected = true;
        start = headEnd;
      }
    }

    // Drop the document's closing tags, which are emitted at the very end of
    // the stream instead. Matches in later batches shouldn't happen in
    // practice, but are left alone to avoid corrupting unexpected output.
    const suffixStart = suffixStripped ? -1 : html.indexOf(DOCUMENT_CLOSE_SUFFIX, start);
    if (suffixStart === -1) {
      enqueueHtml(start, html.length);
    } else {
      suffixStripped = true;
      enqueueHtml(start, suffixStart);
      enqueueHtml(suffixStart + DOCUMENT_CLOSE_SUFFIX.length, html.length);
    }
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffered.push(chunk);

      if (timeoutId !== null) return;

      timeoutId = setTimeout(() => {
        try {
          flushBuffered(controller);

          const rscScripts = rscEmbed.flush();
          if (rscScripts) {
            controller.enqueue(rscScripts);
          }
        } catch {
          // Stream was cancelled between when the timeout was registered and
          // when it fired (e.g. client disconnected, health-check cancelled
          // the response body). Ignore — the stream is already closed.
        }

        timeoutId = null;
      }, 0);
    },

    async flush(controller) {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      flushBuffered(controller, true);

      if (!injected) {
        emitInsertion(controller);
        injected = true;
      } else if (insertsPerFlush) {
        emitInsertion(controller);
      }

      controller.enqueue(await rscEmbed.finalize());

      // Emit `</body></html>` last so the document always terminates with a
      // well-formed close, after any trailing flight chunks / preinit scripts.
      // Mirrors Next.js's `createMoveSuffixStream` behaviour (#1532).
      controller.enqueue(encoder.encode(DOCUMENT_CLOSE_SUFFIX));
    },
  });
}
