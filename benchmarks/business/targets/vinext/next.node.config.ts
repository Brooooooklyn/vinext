import type { NextConfig } from "next";

// harness/setup.mjs copies this to targets/vinext-node/next.config.ts.
const nextConfig: NextConfig = {
  output: "standalone",
  turbopack: { root: process.cwd() },
  typescript: { ignoreBuildErrors: true },
};

export default nextConfig;
