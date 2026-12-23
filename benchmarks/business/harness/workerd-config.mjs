#!/usr/bin/env node
// Makes the config with which workerd serves a build output that has local upstreams.
//
//   node harness/workerd-config.mjs targets/vinext     writes targets/vinext/.cloudflare/workerd.bin
//   workerd serve --experimental --binary targets/vinext/.cloudflare/workerd.bin -s http=127.0.0.1:PORT
//
// Why: `workerd serve <project>` lets the Worker connect to public addresses only, so the mock
// backend and pgbouncer on 127.0.0.1 are out of reach ("connecting to 127.0.0.1:9100 is not
// allowed"). A project config has no setting for that. workerd's documentation says to use a
// native config with an `internet` service that allows private addresses:
// https://github.com/cloudflare/workerd, docs-site/content/docs/cloudflare-compat.md, "TCP sockets".
//
// So this takes the config that `workerd serve <project>` would run, from `workerd compile
// --config-only`, and appends that one service to it. Nothing else is different.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const WORKERD = path.join(import.meta.dirname, "node_modules/workerd/bin/workerd");

const INTERNET = `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(
  name = "internet",
  network = (allow = ["public", "private"], tlsOptions = (trustBrowserCas = true)),
)]);
`;

/** Writes the config for the project's build output, and returns its path. */
export function prepareWorkerdConfig(project, workerd = WORKERD) {
  const directory = path.join(path.resolve(project), ".cloudflare");
  const compile = (config) =>
    execFileSync(workerd, ["compile", "--config-only", config], { maxBuffer: 1 << 30 });

  const internet = path.join(directory, "internet.capnp");
  fs.writeFileSync(internet, INTERNET);
  const merged = appendServices(compile(path.resolve(project)), compile(internet));
  fs.rmSync(internet);

  const output = path.join(directory, "workerd.bin");
  fs.writeFileSync(output, merged);
  return output;
}

// --- Cap'n Proto ----------------------------------------------------------------------------
//
// `services` is the first pointer of the root struct, a list of structs. A longer list needs a new
// place, so it goes into a new segment at the end of the message. The elements' pointers become
// "double-far" pointers to the content that they already had, and that content does not move.
// See https://capnproto.org/encoding.html.

const WORD = 8;
const STRUCT = 0;
const LIST = 1;
const FAR = 2;
const BYTES = 2;
const POINTERS = 6;
const COMPOSITE = 7;

/** Splits an encoded message into its segments. */
function readSegments(message) {
  const count = message.readUInt32LE(0) + 1;
  let offset = Math.ceil((1 + count) / 2) * WORD;
  return Array.from({ length: count }, (_, index) => {
    const size = message.readUInt32LE(4 + 4 * index) * WORD;
    const segment = Buffer.from(message.subarray(offset, offset + size));
    offset += size;
    return segment;
  });
}

function writeSegments(segments) {
  const header = Buffer.alloc(Math.ceil((1 + segments.length) / 2) * WORD);
  header.writeUInt32LE(segments.length - 1, 0);
  segments.forEach((segment, index) => header.writeUInt32LE(segment.length / WORD, 4 + 4 * index));
  return Buffer.concat([header, ...segments]);
}

/**
 * Follows the pointer in word `at` of a segment, through any far pointers. Returns undefined for a
 * null pointer, else where the content is, and the pointer itself with an offset of 0.
 */
function follow(segments, segment, at) {
  const low = segments[segment].readUInt32LE(at * WORD);
  const high = segments[segment].readUInt32LE(at * WORD + 4);
  if (low === 0 && high === 0) return undefined;
  const kind = low & 3;
  if (kind === STRUCT || kind === LIST) {
    return { segment, word: at + 1 + (low >> 2), tag: { low: kind, high } };
  }
  if (kind !== FAR) throw new Error("Unexpected capability pointer in the config");
  const pad = low >>> 3;
  if ((low & 4) === 0) return follow(segments, high, pad);
  // Double-far: the pad is a far pointer to the content, then the pointer that describes it.
  const landing = segments[high];
  return {
    segment: landing.readUInt32LE(pad * WORD + 4),
    word: landing.readUInt32LE(pad * WORD) >>> 3,
    tag: {
      low: landing.readUInt32LE((pad + 1) * WORD),
      high: landing.readUInt32LE((pad + 1) * WORD + 4),
    },
  };
}

function readServices(segments) {
  const root = follow(segments, 0, 0);
  const slot = root.word + (root.tag.high & 0xffff);
  const list = follow(segments, root.segment, slot);
  if ((list.tag.low & 3) !== LIST || (list.tag.high & 7) !== COMPOSITE) {
    throw new Error("Config.services is not a list of structs");
  }
  const data = segments[list.segment];
  const sizes = data.readUInt32LE(list.word * WORD + 4);
  return {
    slot: { segment: root.segment, word: slot },
    segment: list.segment,
    first: list.word + 1,
    count: data.readUInt32LE(list.word * WORD) >>> 2,
    dataWords: sizes & 0xffff,
    pointers: sizes >>> 16,
  };
}

/** The config `base` with the services of the config `extra` after its own. */
function appendServices(base, extra) {
  const baseSegments = readSegments(base);
  const extraSegments = readSegments(extra);
  // With one segment it has no far pointers, whose segment numbers would have to change.
  if (extraSegments.length !== 1) throw new Error("The added config must have one segment");
  const lists = [readServices(baseSegments), readServices(extraSegments)];
  const [{ slot, dataWords, pointers }] = lists;
  if (lists[1].dataWords !== dataWords || lists[1].pointers !== pointers) {
    throw new Error("The configs have different layouts");
  }

  const segments = [...baseSegments, ...extraSegments];
  const added = segments.length;
  const size = dataWords + pointers;
  const count = lists[0].count + lists[1].count;
  // The list's landing pad and its tag, the elements, and at most one pad of two words per pointer.
  const target = Buffer.alloc((2 + count * size + count * pointers * 2) * WORD);
  target.writeUInt32LE(LIST, 0);
  target.writeUInt32LE(((count * size) << 3) | COMPOSITE, 4);
  target.writeUInt32LE(count << 2, WORD);
  target.writeUInt32LE((pointers << 16) | dataWords, WORD + 4);

  let element = 2;
  let pad = 2 + count * size;
  for (const [message, list] of lists.entries()) {
    const own = message === 0 ? baseSegments : extraSegments;
    const shift = message === 0 ? 0 : baseSegments.length;
    for (let index = 0; index < list.count; index++, element += size) {
      const source = list.first + index * size;
      own[list.segment].copy(target, element * WORD, source * WORD, (source + dataWords) * WORD);
      for (let pointer = dataWords; pointer < size; pointer++) {
        const content = follow(own, list.segment, source + pointer);
        if (!content) continue;
        target.writeUInt32LE(((pad << 3) | 4 | FAR) >>> 0, (element + pointer) * WORD);
        target.writeUInt32LE(added, (element + pointer) * WORD + 4);
        target.writeUInt32LE(((content.word << 3) | FAR) >>> 0, pad * WORD);
        target.writeUInt32LE(content.segment + shift, pad * WORD + 4);
        target.writeUInt32LE(content.tag.low, (pad + 1) * WORD);
        target.writeUInt32LE(content.tag.high, (pad + 1) * WORD + 4);
        pad += 2;
      }
    }
  }
  segments.push(target);

  segments[slot.segment].writeUInt32LE(FAR, slot.word * WORD);
  segments[slot.segment].writeUInt32LE(added, slot.word * WORD + 4);
  return writeSegments(segments);
}

/** The config `base` with V8 flags such as "--max-semi-space-size=32". */
export const addV8Flags = (base, flags) => setTexts(base, 2, flags);

/** The config `base` with workerd's switches for unfinished changes, "workerd-autogate-...". */
export const addAutogates = (base, names) => setTexts(base, 4, names);

/** Sets a list of texts that is empty in `base`: the pointer at `index` of the root struct. */
function setTexts(base, index, flags) {
  const segments = readSegments(base);
  const root = follow(segments, 0, 0);
  if (root.tag.high >>> 16 <= index) throw new Error("The config has no place for the list");
  const slot = (root.word + (root.tag.high & 0xffff) + index) * WORD;
  if (segments[root.segment].readBigUInt64LE(slot) !== 0n) throw new Error("The list is set");

  // The list's landing pad, one pointer per flag, and the texts, which end with a zero byte.
  const texts = flags.map((flag) => Buffer.from(`${flag}\0`));
  const words = texts.map((text) => Math.ceil(text.length / WORD));
  const target = Buffer.alloc((1 + flags.length + words.reduce((a, b) => a + b, 0)) * WORD);
  target.writeUInt32LE(LIST, 0);
  target.writeUInt32LE((flags.length << 3) | POINTERS, 4);
  let at = 1 + flags.length;
  for (const [i, text] of texts.entries()) {
    target.writeUInt32LE(((at - (i + 2)) << 2) | LIST, (1 + i) * WORD);
    target.writeUInt32LE((text.length << 3) | BYTES, (1 + i) * WORD + 4);
    text.copy(target, at * WORD);
    at += words[i];
  }
  segments.push(target);
  segments[root.segment].writeUInt32LE(FAR, slot);
  segments[root.segment].writeUInt32LE(segments.length - 1, slot + 4);
  return writeSegments(segments);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const project = process.argv[2];
  if (!project) {
    console.error("Usage: node harness/workerd-config.mjs <project>");
    process.exit(2);
  }
  console.log(prepareWorkerdConfig(project));
}
