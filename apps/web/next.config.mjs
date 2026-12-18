/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export: every route is a plain HTML file under apps/web/out.
  output: "export",
  // The core package ships TypeScript sources through its package exports.
  transpilePackages: ["@signalkiln/core"],
};

export default nextConfig;
