import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { lazyModule } from "../packages/vinext/src/utils/lazy-module.js";

afterEach(() => vi.unstubAllEnvs());

describe("lazyModule", () => {
  it("loads nothing until the first use, and then only once in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const load = vi.fn(async () => ({ version: 1 }));
    const loadVersion = lazyModule(load);
    expect(load).not.toHaveBeenCalled();

    const first = await loadVersion();
    // No promise, which workerd would tie to the request that made it.
    expect(loadVersion()).toBe(first);
    expect(await loadVersion()).toEqual({ version: 1 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("loads again after a load that failed", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("chunk is missing"))
      .mockResolvedValue("loaded");
    const loadValue = lazyModule(load);

    await expect(loadValue()).rejects.toThrow("chunk is missing");
    await expect(loadValue()).resolves.toBe("loaded");
    expect(await loadValue()).toBe("loaded");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("gives each of several first uses its own load", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const load = vi.fn(async () => "loaded");
    const loadValue = lazyModule(load);
    const first = loadValue();
    const second = loadValue();

    expect(first).not.toBe(second);
    expect([await first, await second]).toEqual(["loaded", "loaded"]);
  });

  it("returns the module as it is now in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    let version = 1;
    const loadVersion = lazyModule(async () => version);

    expect(await loadVersion()).toBe(1);
    version = 2;
    expect(await loadVersion()).toBe(2);
  });
});
