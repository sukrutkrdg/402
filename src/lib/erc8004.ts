/**
 * ERC-8004 (Trustless Agents) registration file, served at
 * /.well-known/agent-registration.json.
 *
 * The owner registers once on Base with
 *   IdentityRegistry(0x8004A169FB4a3325136EB29fA0ceB6D2e539a432).register(AGENT_URI)
 * Because the file lives on the same domain as every endpoint it lists, that
 * domain counts as verified (ERC-8004 "Endpoint Domain Verification").
 * Indexers such as Agent Arena and 8004 explorers read agents from that
 * registry. After registering, put the minted agentId in ERC8004_AGENT_ID.
 */

export const ERC8004_REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
export const ERC8004_CHAIN_ID = 8453;
// Minted 2026-12-25, tx 0xb5ca2416bd9decfd2b3385e15df884e834414901f51ae87253836ac52bae76a1.
// (1241979 is an accidental duplicate from a second click, same agentURI.)
export const ERC8004_AGENT_ID: number | null = 1241978;
export const AGENT_URI_PATH = "/.well-known/agent-registration.json";

export function agentRegistration(origin: string, agentId: number | null = ERC8004_AGENT_ID) {
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: "x402 Bazaar",
    description:
      "Token safety and guarded swaps for AI agents — paid per call in USDC over x402 on Base and Solana, or funded once with a plain USDC/USDT transfer on Ethereum mainnet (POST /api/credits/ethereum, or signature-free pre-orders at POST /api/credits/ethereum/order → prepaid x-credit-token, zero per-call gas or signature; unused paid principal refundable to the paying wallet via POST /api/credits/refund). Honeypot, rug-pull and scam checks (token-verdict, eth-token-verdict, arb-token-verdict, sol-token-verdict, honeypot-check), pre-trade GO/HOLD/STOP gates, and guarded swaps (safe-swap, eth-safe-swap, arb-safe-swap, op-safe-swap, sol-safe-swap): the token is checked and the owner's rules applied before an unsigned swap transaction is returned (Base, Arbitrum, Ethereum and Optimism: better of 0x and LCX Liberty DEX; Solana: Jupiter). Known router, exact amount, payout to your own wallet; we never hold funds. $0.03 per check, $0.04 per guarded swap, one free call a day, prepaid credit packs.",
    image: `${origin}/icon`,
    services: [
      { name: "web", endpoint: origin },
      { name: "A2A", endpoint: `${origin}/.well-known/agent-card.json`, version: "0.3.0" },
      { name: "MCP", endpoint: `${origin}/api/mcp`, version: "2025-06-18" },
      { name: "x402", endpoint: `${origin}/.well-known/x402` },
      { name: "email", endpoint: "contact@402.com.tr" },
    ],
    x402Support: true,
    active: true,
    registrations:
      agentId === null ? [] : [{ agentId, agentRegistry: `eip155:${ERC8004_CHAIN_ID}:${ERC8004_REGISTRY}` }],
    supportedTrust: [],
  };
}
