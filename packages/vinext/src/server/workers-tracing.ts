import type {
  FrameworkTracingBackendSpan,
  FrameworkTracingIntegration,
} from "./framework-tracer.js";

export type WorkersTracingException =
  | string
  | { code: string | number; name?: string; message?: string; stack?: string }
  | { code?: string | number; name: string; message?: string; stack?: string }
  | { code?: string | number; name?: string; message: string; stack?: string };

export type WorkersTracingSpan = {
  readonly isTraced: boolean;
  recordException?(exception: WorkersTracingException): void;
  setAttribute(key: string, value: boolean | number | string): void;
  setStatus?(status: { code: "error"; message?: string }): void;
  updateName?(name: string): void;
};

export type WorkersTracing = {
  enterSpan<T>(name: string, callback: (span: WorkersTracingSpan) => T): T;
  getActiveSpan?(): WorkersTracingSpan | undefined;
};

function readExceptionField(error: object, key: string): unknown {
  try {
    return Reflect.get(error, key);
  } catch {
    // A malformed accessor must not erase the other readable exception fields.
    return undefined;
  }
}

function normalizeException(error: unknown): WorkersTracingException {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const code = readExceptionField(error, "code");
    const name = readExceptionField(error, "name");
    const message = readExceptionField(error, "message");
    const stack = readExceptionField(error, "stack");
    const details = {
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof message === "string" ? { message } : {}),
      ...(typeof stack === "string" ? { stack } : {}),
    };
    if (typeof code === "string" || typeof code === "number") return { ...details, code };
    if (typeof name === "string") return { ...details, name };
    if (typeof message === "string") return { ...details, message };
  }
  try {
    return String(error);
  } catch {
    // Do not replace the application error if its string conversion also throws.
    return "Unknown exception";
  }
}

/** The span of work that isn't traced. A span that starts untraced stays so. */
const UNTRACED_SPAN: FrameworkTracingBackendSpan = { setAttribute() {} };

export function createWorkersTracingIntegration(
  tracing: WorkersTracing,
): FrameworkTracingIntegration {
  // workerd converts an attribute to native strings before it drops it for a
  // span that isn't traced, so only traced spans are given any.
  const backendSpan = (span: WorkersTracingSpan): FrameworkTracingBackendSpan => ({
    recordException: (error) => {
      if (span.isTraced) span.recordException?.(normalizeException(error));
    },
    setAttribute: (key, value) => {
      if (span.isTraced) span.setAttribute(key, value);
    },
    setErrorStatus: (message) => span.setStatus?.({ code: "error", message }),
    updateName: (name) => span.updateName?.(name),
  });

  return {
    id: "cloudflare-workers",
    getActiveSpan() {
      const span = tracing.getActiveSpan?.();
      return span ? backendSpan(span) : undefined;
    },
    isRecording() {
      // A span that starts inside an untraced one isn't traced either.
      return tracing.getActiveSpan?.()?.isTraced !== false;
    },
    enterSpan(descriptor, callback) {
      return tracing.enterSpan(descriptor.name, (span) => {
        if (!span.isTraced) return callback(UNTRACED_SPAN);
        for (const [key, value] of Object.entries(descriptor.attributes)) {
          span.setAttribute(key, value);
        }
        return callback(backendSpan(span));
      });
    },
  };
}
