const store = globalThis as typeof globalThis & { __bufferedBodyEvents?: string[] };

/** Shared with middleware, which is another copy of this module. */
export const events = (store.__bufferedBodyEvents ??= []);
