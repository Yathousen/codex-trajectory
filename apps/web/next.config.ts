import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const buildId = process.env.CODEX_TRAJECTORY_BUILD_ID;

if (buildId && !/^[0-9a-f]{40}$/.test(buildId)) {
  throw new Error("CODEX_TRAJECTORY_BUILD_ID must be a 40-character Git commit SHA.");
}

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "font-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  agentRules: false,
  ...(buildId ? { generateBuildId: async () => buildId } : {}),
  images: {
    unoptimized: true,
  },
  output: "standalone",
  outputFileTracingRoot: repositoryRoot,
  poweredByHeader: false,
  transpilePackages: ["@codex-trajectory/shared"],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
