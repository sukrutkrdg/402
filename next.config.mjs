import { envFingerprint } from "./scripts/env-fingerprint.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Published by /api/health so the Ignored Build Step can tell an env-only
  // redeploy apart from a no-op one (see scripts/env-fingerprint.mjs).
  env: { BUILD_ENV_FP: envFingerprint() },
  // @x402/next runtime-imports "@x402/extensions/bazaar" with webpackIgnore, so
  // the package must exist as real files in the serverless bundle — otherwise
  // every request logs "Failed to load bazaar extension: Cannot find package".
  // Keeping it external makes Next trace it into node_modules instead of
  // bundling it away.
  // mppx (src/lib/mpp-pay.ts) imports the optional MCP SDK in a branch we never
  // reach; bundling it fails the build on that missing package.
  serverExternalPackages: ["@x402/extensions", "mppx"],
  // mpp.402.com.tr (MPP_HOST in src/lib/mpp-pay.ts) has only the MPP routes and a
  // description of its own; everything else there goes to the main site.
  async redirects() {
    const has = [{ type: "host", value: "mpp.402.com.tr" }];
    return [
      { source: "/", has, destination: "https://402.com.tr/", permanent: false },
      { source: "/:path((?!api/mpp/|openapi\\.json$).+)", has, destination: "https://402.com.tr/:path", permanent: false },
    ];
  },
  async rewrites() {
    return [
      { source: "/openapi.json", has: [{ type: "host", value: "mpp.402.com.tr" }], destination: "/api/openapi/mpp" },
      // Serve the Farcaster Mini App manifest at the well-known path.
      { source: "/.well-known/farcaster.json", destination: "/api/farcaster-manifest" },
      // Machine-readable x402 service catalog for agent/indexer discovery.
      { source: "/.well-known/x402", destination: "/api/catalog" },
      // Extra discovery filenames various scanners/directories crawl.
      { source: "/.well-known/x402.json", destination: "/api/catalog" },
      { source: "/.well-known/x402-bazaar.json", destination: "/api/catalog" },
      { source: "/.well-known/mcp.json", destination: "/api/mcp-manifest" },
      // ERC-8257 (Agent Tool Registry) manifests, one per hero tool.
      { source: "/.well-known/ai-tool/:slug.json", destination: "/api/ai-tool/:slug" },
      // MCP server card — lets registries (Smithery) list our tools without scanning.
      { source: "/.well-known/mcp/server-card.json", destination: "/api/mcp-server-card" },
      // A2A agent card (current name, plus the older agent.json some crawlers still read).
      { source: "/.well-known/agent-card.json", destination: "/api/a2a/card" },
      { source: "/.well-known/agent.json", destination: "/api/a2a/card" },
      // ERC-8004 registration file (the agentURI registered on Base).
      { source: "/.well-known/agent-registration.json", destination: "/api/agent-registration" },
      // Seller-origin signing: the published Ed25519 key that verifies response signatures.
      { source: "/.well-known/402-signing-key.json", destination: "/api/signing-key" },
      // AI/agent discovery files.
      { source: "/llms.txt", destination: "/api/llms" },
      { source: "/openapi.json", destination: "/api/openapi" },
    ];
  },
  async headers() {
    // Public, read-only discovery endpoints are meant to be fetched by agents
    // and browsers from anywhere — allow CORS explicitly. Gated/spend endpoints
    // (revenue, usage, payments, buy, cron) are deliberately NOT listed.
    return [
      {
        // Every page and API answer. Framing is NOT restricted here: the Farcaster /
        // Base App mini app embeds the site, and the wallet's own confirmation is the
        // clickjacking backstop for anything that moves funds.
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        source: "/api/:path(catalog|openapi|llms|status|public-stats|mcp-manifest|mcp-server-card)",
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      },
      {
        // A browser client can only pay if it may read our payment terms and
        // may send its signature: without the last two it never gets past 402.
        source: "/api/x402/:service*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Expose-Headers", value: "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, X-CREDIT-BALANCE, X-PAID-VIA, X-REFUNDED, X-REPLAYED, X-REPLAYED-FROM" },
          { key: "Access-Control-Allow-Headers", value: "PAYMENT-SIGNATURE, X-PAYMENT, X-CREDIT-TOKEN, X-402-FREE, X-X402-FORCE, CONTENT-TYPE, ACCEPT, ACCESS-CONTROL-EXPOSE-HEADERS" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          { key: "Access-Control-Max-Age", value: "86400" },
        ],
      },
      {
        source: "/api/mpp/:service*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Expose-Headers", value: "WWW-Authenticate, Payment-Receipt" },
          { key: "Access-Control-Allow-Headers", value: "AUTHORIZATION, CONTENT-TYPE, ACCEPT" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          { key: "Access-Control-Max-Age", value: "86400" },
        ],
      },
      {
        source: "/.well-known/:path*",
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      },
      {
        source: "/:path(llms\\.txt|openapi\\.json)",
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      },
    ];
  },
};

export default nextConfig;
