import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Ignored by `vercel build`, which makes its functions from the same build.
  output: "standalone",
  // harness/setup.mjs makes several projects from one source tree: do not look for a workspace.
  turbopack: { root: process.cwd() },
  typescript: { ignoreBuildErrors: true },
};

export default nextConfig;
