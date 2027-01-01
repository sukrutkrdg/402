/**
 * MCP discovery manifest served at /.well-known/mcp.json — lets MCP-aware
 * clients/agents discover the x402 Bazaar MCP server. Read-only, public.
 */

import { getSiteUrl } from "@/lib/config";
import { nearCreditHint } from "@/lib/near-funding";
import { ethCreditHint } from "@/lib/eth-credits";
import { SERVICES } from "@/lib/services";

export const dynamic = "force-dynamic";

export function GET() {
  const SITE = getSiteUrl();
  // Counted, never typed: this manifest is read by registries, and a hardcoded
  // number here was still advertising "60+" at 118 tools.
  const toolCount = SERVICES.filter((s) => !s.hidden).length;
  return Response.json({
    name: "x402-bazaar-mcp",
    description:
      `MCP server exposing x402 Bazaar's ${toolCount} tools for agents on Base, Arbitrum, Ethereum, Optimism, BNB Chain, Polygon, Avalanche, Linea, Unichain, Sonic, Scroll, Berachain, World Chain, Robinhood, NEAR and Solana: check a token before trading (GO/HOLD/STOP) on any of those EVM chains or Solana, then check-then-swap with a guarded transaction on 13 EVM chains (0x, plus LCX on Base, Arbitrum, Ethereum and Optimism) and Solana (Jupiter), or across chains via NEAR Intents — plus wallet intel, lending health, web and AI reads. Zero-config free tier (1 call/day/service, then a preview); pay for unlimited with a prepaid credit token (X402_CREDIT_TOKEN — no wallet) or a wallet key (AGENT_PRIVATE_KEY). No API keys.${ethCreditHint(SITE)}${nearCreditHint(SITE)}`,
    version: "0.3.5",
    registry: "io.github.sukrutkrdg/x402-bazaar-mcp",
    npm: "https://www.npmjs.com/package/x402-bazaar-mcp",
    transport: "stdio",
    install: { command: "npx", args: ["-y", "x402-bazaar-mcp"], env: ["X402_CREDIT_TOKEN", "AGENT_PRIVATE_KEY"] },
    // Hosted / no-install: connect over the network (Streamable HTTP). Pass a
    // prepaid credit token via the `x-credit-token` header for unlimited calls.
    remote: { transport: "streamable-http", url: `${SITE}/api/mcp`, auth: { header: "x-credit-token", note: `prepaid credit token (ck_…) from buy-credits — optional; without it you get 1 free call/day/tool (the server requests it with the x-402-free header).${ethCreditHint(SITE)}${nearCreditHint(SITE)}` } },
    serverCard: `${SITE}/.well-known/mcp/server-card.json`,
    catalog: `${SITE}/.well-known/x402`,
    homepage: SITE,
  });
}
