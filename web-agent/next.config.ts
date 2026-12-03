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
};

export default nextConfig;
