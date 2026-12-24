import type { NextConfig } from "next";

// The Worker's Next config: that of targets/next without `output`, which is for Node.js servers.
const nextConfig: NextConfig = {
  turbopack: { root: process.cwd() },
  typescript: { ignoreBuildErrors: true },
};

export default nextConfig;
