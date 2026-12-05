import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@metaavatar/avatar-runtime", "@metaavatar/protocol"],
  reactStrictMode: true,
  // Keep the dev badge clear of the navigation rail's Settings link.
  devIndicators: { position: "bottom-right" },
  headers() {
    const always = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ];
    return [
      // Studio itself may never be shown inside another site's page (that is how a signed-in
      // person gets tricked into clicking things). Only the public embed page, /e/..., may be.
      {
        source: "/((?!e/).*)",
        headers: [...always, { key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
      },
      { source: "/e/:key*", headers: always },
    ];
  },
};
export default config;
