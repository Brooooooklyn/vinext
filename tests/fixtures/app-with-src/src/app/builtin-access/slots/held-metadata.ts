type HeldMetadata = { promise: Promise<void>; release: () => void };

const state = globalThis as typeof globalThis & { __builtinAccessHeldMetadata?: HeldMetadata };

/** Resolves once `/builtin-access/slots/release` is requested. */
export function holdMetadata(): Promise<void> {
  if (!state.__builtinAccessHeldMetadata) {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.__builtinAccessHeldMetadata = { promise, release };
  }
  return state.__builtinAccessHeldMetadata.promise;
}

export function releaseMetadata(): void {
  state.__builtinAccessHeldMetadata?.release();
  state.__builtinAccessHeldMetadata = undefined;
}
