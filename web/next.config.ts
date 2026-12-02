import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // The browser contract test uses this loopback origin for Next.js dev resources only.
  allowedDevOrigins: ["127.0.0.1"],
  async headers() {
    return [
      {
        source: "/authorize",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0, must-revalidate" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
