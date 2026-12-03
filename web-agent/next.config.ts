import path from "node:path";
import type { NextConfig } from "next";

// The app imports the agent's core straight from ../agent/src (one
// implementation for the terminal and the web), so the build must be allowed
// to read files outside this folder: Turbopack's root and the file tracing
// root are the repository root. On Vercel this needs "Include files outside
// the root directory in the Build Step" (on by default).
const repositoryRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  turbopack: {
    root: repositoryRoot,
  },
  outputFileTracingRoot: repositoryRoot,
  poweredByHeader: false,
  // On every response, pages and API alike. The pages' Content-Security-
  // Policy is set per request in proxy.ts (it needs a nonce); the API only
  // returns JSON and NDJSON, so it gets a policy that allows nothing.
  async headers() {
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    return [
      { source: "/:path*", headers: common },
      { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" }] },
    ];
  },
};

export default nextConfig;
