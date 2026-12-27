/**
 * Shared Ethereum mainnet RPC transport: configured endpoint (ETHEREUM_RPC_URL)
 * first, then explicit opt-in provider endpoints (ETH_ALCHEMY_RPC_URL,
 * ETH_INFURA_RPC_URL, ETHEREUM_RPC_FALLBACKS), then public Ethereum RPCs and
 * viem's mainnet default — so Ethereum credit claims, wallet recovery and
 * eth-safe-swap do not depend on a single public RPC node.
 */

import { fallback, http, type Transport } from "viem";

const PUBLIC_ETH_RPCS = [
  "https://ethereum-rpc.publicnode.com",
  "https://eth.drpc.org",
];

export function ethTransport(timeoutMs = 8000, batch = false): Transport {
  const opts = batch ? { timeout: timeoutMs, batch: { wait: 0 } } : { timeout: timeoutMs };

  const endpoints: string[] = [];
  const add = (u: string | undefined) => {
    const t = u?.trim();
    if (t && !endpoints.includes(t)) endpoints.push(t);
  };

  add(process.env.ETHEREUM_RPC_URL);
  add(process.env.ETH_ALCHEMY_RPC_URL);
  add(process.env.ETH_INFURA_RPC_URL);
  for (const u of (process.env.ETHEREUM_RPC_FALLBACKS ?? "").split(",")) add(u);
  for (const u of PUBLIC_ETH_RPCS) add(u);

  return fallback([...endpoints.map((url) => http(url, opts)), http(undefined, opts)], { rank: false });
}
