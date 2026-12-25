// The entry file of both variants of live/coldpairs.mjs. Not part of vinext.
// It says which isolate answered, the how-manieth request of that isolate it was, and which version
// of the Worker: in the log, and in the header x-bench-isolate. Only for requests with x-bench-id.
//
// coldpairs.mjs copies this file into bundle/ and writes eager-modules.js next to it: the modules
// to load while the isolate starts. For "lazy" that file is empty. Nothing else differs.
import app from "./index.js";
import "./eager-modules.js";
export * from "./index.js";
let isolate;
let count = 0;
export default {
  ...app,
  async fetch(request, env, ctx) {
    isolate ??= crypto.randomUUID().slice(0, 8);
    const seen = { isolate, count: ++count, version: env.CF_VERSION_METADATA.id };
    const bench = request.headers.get("x-bench-id");
    if (!bench) return app.fetch(request, env, ctx);
    console.log(JSON.stringify({ bench, ...seen }));
    let response = await app.fetch(request, env, ctx);
    const value = Object.values(seen).join(" ");
    try {
      response.headers.set("x-bench-isolate", value);
    } catch {
      // Headers of an answer that another server gave can't be changed.
      response = new Response(response.body, response);
      response.headers.set("x-bench-isolate", value);
    }
    return response;
  },
};
