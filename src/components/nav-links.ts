export interface NavLinkItem {
  href: string;
  label: string;
  external?: boolean;
}

export interface NavGroup {
  id: string;
  label: string;
  links: NavLinkItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "product",
    label: "Product",
    links: [
      { href: "/", label: "Marketplace" },
      { href: "/services", label: "All services" },
      { href: "/app", label: "Token check" },
      { href: "/wallet-check", label: "Wallet check" },
      { href: "/stocks", label: "Stocks" },
      { href: "/swap", label: "Swap" },
      { href: "/near", label: "NEAR" },
    ],
  },
  {
    id: "agents",
    label: "Agents",
    links: [
      { href: "/agents", label: "MCP & integrations" },
      { href: "/guard", label: "402 Guard" },
      { href: "/credits", label: "Prepaid credits" },
      { href: "/fleet", label: "Fleet spend limits" },
      { href: "/workflows", label: "Workflows" },
      { href: "/partners", label: "Wallet & DEX partners" },
    ],
  },
  {
    id: "developers",
    label: "Developers",
    links: [
      { href: "/playground", label: "Playground" },
      { href: "/terminal", label: "Terminal" },
      { href: "/dashboard", label: "Dashboard" },
      { href: "/leaderboard", label: "Leaderboard" },
      { href: "/radar", label: "Radar" },
      { href: "/scout", label: "Service scout" },
      { href: "/status", label: "System status" },
      { href: "/accuracy", label: "Track record" },
      {
        href: "https://docs.cdp.coinbase.com/x402/core-concepts/builder-codes",
        label: "x402 docs",
        external: true,
      },
    ],
  },
];

export const CTA_LINK = { href: "/app", label: "Check a token" };

export const FOOTER_LINKS = [
  {
    title: "Product",
    links: [
      { href: "/app", label: "Token check" },
      { href: "/wallet-check", label: "Wallet check" },
      { href: "/services", label: "All services" },
      { href: "/stocks", label: "Tokenized stocks" },
      { href: "/swap", label: "Swap" },
      { href: "/credits", label: "Prepaid credits" },
    ],
  },
  {
    title: "Agents & developers",
    links: [
      { href: "/agents", label: "MCP & integrations" },
      { href: "/guard", label: "402 Guard" },
      { href: "/partners", label: "Wallet & DEX partners" },
      { href: "/playground", label: "Playground" },
      { href: "/terminal", label: "Terminal" },
      { href: "/workflows", label: "Workflows" },
      { href: "/fleet", label: "Fleet" },
      { href: "/embed", label: "Embed" },
    ],
  },
  {
    title: "Network & data",
    links: [
      { href: "/dashboard", label: "Dashboard" },
      { href: "/leaderboard", label: "Leaderboard" },
      { href: "/radar", label: "Radar" },
      { href: "/scout", label: "Service scout" },
      { href: "/status", label: "System status" },
      { href: "/accuracy", label: "Track record" },
      { href: "/near", label: "NEAR" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/terms", label: "Terms" },
      { href: "/privacy", label: "Privacy" },
      { href: "/brand", label: "Brand assets" },
      { href: "https://github.com/sukrutkrdg/402", label: "GitHub", external: true },
      { href: "https://github.com/sukrutkrdg/x402-bazaar-mcp", label: "MCP GitHub", external: true },
      { href: "https://x.com/sukrutkrdg", label: "X @sukrutkrdg", external: true },
    ],
  },
];