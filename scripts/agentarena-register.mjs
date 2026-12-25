/**
 * Register x402 Bazaar on Agent Arena (ERC-8004 identity, basic tier, $0.05 USDC on Base).
 * The OWNER runs this; it pays from BASE_PAYER_KEY. The payment is pinned: Base USDC only,
 * to Agent Arena's payTo only, at most 0.05 USDC. Anything else is refused before signing.
 *   node --env-file=<.env with BASE_PAYER_KEY> scripts/agentarena-register.mjs          (dry run: shows the 402)
 *   node --env-file=<...> scripts/agentarena-register.mjs --send                      (pays and registers)
 * SECURITY: the key is read from env and never printed.
 */
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

const URL_ = "https://agentarena.site/api/register";
const PAY_TO = "0xb5d3f68c487eada2d58154b8f4b744868ccafee6";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const MAX = 50_000n; // 0.05 USDC

const body = {
  name: "x402 Bazaar",
  description:
    "Token safety and guarded swaps for AI agents, paid per call in USDC over x402 on Base and Solana. Honeypot, rug-pull and scam checks (token-verdict, honeypot-check, sol-token-verdict, arb-token-verdict), pre-trade GO/HOLD/STOP gates, and safe-swap: the token is checked and the owner's rules applied before an unsigned swap transaction is returned (Base: better of 0x and LCX Liberty DEX; Solana: Jupiter). Known router, exact amount, payout to your own wallet; we never hold funds. $0.03 per check, $0.04 per guarded swap, 1 free call a day, prepaid credit packs. Docs: https://402.com.tr/llms.txt",
  capabilities: ["token-safety", "honeypot-check", "rug-pull-check", "pre-trade", "swap", "trading", "defi", "base", "solana", "x402"],
  services: [
    { name: "x402", endpoint: "https://402.com.tr/api/x402/token-verdict" },
    { name: "A2A", endpoint: "https://402.com.tr/.well-known/agent-card.json", version: "0.3.0" },
    { name: "MCP", endpoint: "https://402.com.tr/api/mcp", version: "2025-06-18" },
    { name: "web", endpoint: "https://402.com.tr" },
  ],
};

const send = process.argv.includes("--send");
if (!send) {
  const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const pr = r.headers.get("payment-required");
  const req = pr ? JSON.parse(Buffer.from(pr, "base64").toString()).accepts?.[0] : null;
  console.log(JSON.stringify({ dryRun: true, status: r.status, amount: req?.amount, payTo: req?.payTo, network: req?.network }));
  console.log("Run again with --send to pay 0.05 USDC and register.");
  process.exit(0);
}

const key = process.env.BASE_PAYER_KEY;
if (!key) { console.error("Set BASE_PAYER_KEY"); process.exit(1); }
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
const pub = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || undefined) });
const client = new x402Client();
registerExactEvmScheme(client, { signer: { ...account, readContract: pub.readContract.bind(pub) } });
client.registerPolicy((_v, reqs) =>
  reqs.filter((r) => {
    try {
      return r.network === "eip155:8453" && String(r.asset).toLowerCase() === USDC && String(r.payTo).toLowerCase() === PAY_TO && BigInt(r.amount) > 0n && BigInt(r.amount) <= MAX;
    } catch { return false; }
  }),
);
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
console.log(JSON.stringify({ status: res.status, payer: account.address, paymentResponse: res.headers.get("payment-response") || null }));
console.log(await res.text());
