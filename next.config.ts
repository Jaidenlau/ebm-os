import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dashboard is fully dynamic (per-request data), so keep caching simple.
  cacheComponents: false,
  serverExternalPackages: ["@electric-sql/pglite", "pg", "unpdf"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
