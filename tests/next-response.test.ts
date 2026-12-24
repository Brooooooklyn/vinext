import { describe, expect, it } from "vite-plus/test";
import { isFullyBufferedBody } from "../packages/vinext/src/server/fully-buffered-response.js";
import { NextResponse } from "../packages/vinext/src/shims/server.js";

describe("NextResponse", () => {
  // Next.js delegates JSON serialization to Response.json(), including its
  // top-level serialization failures:
  // https://github.com/vercel/next.js/blob/491f78099c3ea23be14e66c6d848b50204590e90/packages/next/src/server/web/spec-extension/response.ts#L109-L115
  it.each([
    { name: "undefined", value: undefined },
    { name: "a function", value: () => undefined },
    { name: "a symbol", value: Symbol("invalid-json") },
  ])("rejects $name as a JSON response body", async ({ value }) => {
    const { NextResponse } = await import("../packages/vinext/src/shims/server.js");

    expect(() => NextResponse.json(value)).toThrow(TypeError);
  });

  // The body is built from the serialized text itself, so everything else must
  // still be what Response.json() gives.
  it.each<[string, () => ResponseInit | undefined]>([
    ["no init", () => undefined],
    ["a status", () => ({ status: 201, statusText: "Made" })],
    ["a header record", () => ({ headers: { "X-A": "1", "Cache-Control": "no-store" } })],
    ["its own content type", () => ({ headers: { "Content-Type": "application/problem+json" } })],
    ["an empty content type", () => ({ headers: { "content-type": "" } })],
    [
      "repeated Set-Cookie pairs",
      () => ({
        headers: [
          ["set-cookie", "b=2; Path=/"],
          ["set-cookie", "a=1; Path=/"],
        ],
      }),
    ],
    ["a Headers object", () => ({ headers: new Headers({ "content-type": "text/x-json" }) })],
    [
      "one-shot header entries",
      () => ({
        // Fetch takes any iterable of pairs. TypeScript's `HeadersInit` doesn't.
        headers: new Headers({
          "content-type": "application/vnd.api+json",
          "x-a": "1",
        }).entries() as unknown as [string, string][],
      }),
    ],
    ["a Response as init", () => new Response("other", { status: 202, headers: { "x-b": "2" } })],
  ])("builds the response of Response.json() from %s", async (_name, init) => {
    const value = { text: "é \u{1f600} \ud800", list: [1, null, undefined] };
    const actual = NextResponse.json(value, init());
    const expected = Response.json(value, init());

    expect(actual).toBeInstanceOf(NextResponse);
    expect([...actual.headers]).toEqual([...expected.headers]);
    expect(actual.status).toBe(expected.status);
    expect(actual.statusText).toBe(expected.statusText);
    expect(new Uint8Array(await actual.arrayBuffer())).toEqual(
      new Uint8Array(await expected.arrayBuffer()),
    );
  });

  it("rejects a JSON body for a status without one, as Response.json() does", () => {
    expect(() => Response.json({}, { status: 204 })).toThrow(TypeError);
    expect(() => NextResponse.json({}, { status: 204 })).toThrow(TypeError);
  });

  it("marks a body that is complete in memory as fully buffered", () => {
    const bytes = new Uint8Array([104, 105]);
    for (const response of [
      NextResponse.json({ ok: true }),
      new NextResponse("text"),
      new NextResponse(bytes),
      new NextResponse(bytes.buffer),
      new NextResponse(new DataView(bytes.buffer)),
    ]) {
      expect(isFullyBufferedBody(response)).toBe(true);
    }
  });

  it("marks neither a stream nor a body that starts no response", () => {
    const stream = () => new Response("streamed").body;
    for (const response of [
      new NextResponse(stream()),
      new NextResponse(new Blob(["blob"])),
      new NextResponse(null),
      new NextResponse(),
      new NextResponse(""),
      new NextResponse(new Uint8Array(0)),
      NextResponse.redirect("https://example.com/"),
      NextResponse.next(),
      // A copy that user code builds may pass the body through a stream of its own.
      new NextResponse(NextResponse.json({}).body?.pipeThrough(new TransformStream())),
      NextResponse.json({}).clone(),
    ]) {
      expect(isFullyBufferedBody(response)).toBe(false);
    }
  });

  it("keeps the bytes a handler gave it when the array changes later", async () => {
    const bytes = new TextEncoder().encode("before");
    const response = new NextResponse(bytes);
    bytes.set(new TextEncoder().encode("after!"));

    await expect(response.text()).resolves.toBe("before");
  });
});
