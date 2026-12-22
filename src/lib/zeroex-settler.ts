/**
 * Which 0x Settler a swap may call: the ones 0x's on-chain registry lists right now.
 *
 * 0x redeploys Settler and records each deployment in its Deployer registry (an ERC-721 at
 * the same address on every chain; token id 2 = the taker-submitted Settler that
 * AllowanceHolder.exec calls). `ownerOf(2)` is the current Settler, `prev(2)` the one before it,
 * which stays valid while quotes made just before a redeploy are still in flight.
 * Checked on all 13 EVM chains we serve on 2026-12-22; live 0x quotes on BNB Chain and Polygon
 * targeted exactly ownerOf(2).
 *
 * Without this, AllowanceHolder still bounds the call (only the amount sold, only for one call to
 * the target), but a compromised quote could name a hostile contract as the target and take it.
 */

import { parseAbi, type PublicClient } from "viem";

export const SETTLER_REGISTRY = "0x00000000000004533Fe15556B1E086BB1A72cEae";
const TAKER_SUBMITTED = BigInt(2);
const REGISTRY_ABI = parseAbi(["function ownerOf(uint256 tokenId) view returns (address)", "function prev(uint128 feature) view returns (address)"]);
const TTL_MS = 10 * 60_000;
const ZERO = "0x0000000000000000000000000000000000000000";

const cache = new Map<number, { at: number; settlers: Set<string> }>();

/** The current and previous taker-submitted Settler on a chain (lowercase), or null when the registry cannot be read. */
export async function zeroExSettlers(chainId: number, client: () => PublicClient): Promise<Set<string> | null> {
  const hit = cache.get(chainId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.settlers;
  try {
    const c = client();
    const [current, previous] = await Promise.all([
      c.readContract({ address: SETTLER_REGISTRY, abi: REGISTRY_ABI, functionName: "ownerOf", args: [TAKER_SUBMITTED] }),
      c.readContract({ address: SETTLER_REGISTRY, abi: REGISTRY_ABI, functionName: "prev", args: [TAKER_SUBMITTED] }).catch(() => null),
    ]);
    const settlers = new Set([current, previous].filter((a): a is `0x${string}` => typeof a === "string" && a.toLowerCase() !== ZERO).map((a) => a.toLowerCase()));
    if (!settlers.size) return null;
    cache.set(chainId, { at: Date.now(), settlers });
    return settlers;
  } catch {
    return null;
  }
}

/** Tests only. */
export function _resetSettlerCache() {
  cache.clear();
}
