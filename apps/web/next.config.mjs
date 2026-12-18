import path from "node:path";
import { fileURLToPath } from "node:url";

// Repository root of the pnpm workspace; on Vercel the build runs from apps/web.
const workspaceRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export: every route is a plain HTML file under apps/web/out.
  output: "export",
  // The core package ships TypeScript sources through its package exports.
  transpilePackages: ["@signalkiln/core"],
  // Turbopack and file tracing must agree on the workspace root, or the Vercel build cannot find next.
  outputFileTracingRoot: workspaceRoot,
  turbopack: { root: workspaceRoot },
  // No development indicator badge in screenshots or recordings.
  devIndicators: false,
};

export default nextConfig;
