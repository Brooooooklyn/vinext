/**
 * Wraps an `import()` that runs on every request. The first use loads the
 * module; later ones return what it gave without asking the runtime, which
 * takes about 10 µs even for a module that is loaded.
 *
 * Destructure inside `load`, so that the bundler can drop the other exports:
 *
 *   const loadParse = lazyModule(async () => {
 *     const { parse } = await import("./parse.js");
 *     return parse;
 *   });
 *   const parse = await loadParse();
 */
export function lazyModule<T>(load: () => Promise<T>): () => T | Promise<T> {
  let loaded: T | undefined;
  return () =>
    loaded ??
    load().then((value) => {
      // Never the promise: workerd ties it to the request that made it, and a
      // failed load must be tried again. Development loads each time, because
      // an edit replaces the module.
      if (process.env.NODE_ENV === "production") loaded = value;
      return value;
    });
}
