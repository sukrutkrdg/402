/**
 * Bankr Hook (bankr_v4) launches on the other EVM chains Bankr launches on.
 *
 * Base has its own path in launchpad-origin.ts. On Robinhood Chain every Bankr
 * launch put 85% of supply in the Uniswap v4 PoolManager (pool liquidity) and
 * 15% in a vesting escrow, so "top-10 holders own 100%" fired on every one of
 * them (measured 2026-12-26 on JA 0x99be…9ba3). Neither contract can sell the
 * way a whale can: these holders are read from the factory itself and taken out
 * of the concentration figure, and the launch's terms are reported instead.
 *
 * Proof of origin: BankrLaunchFactory.launcherOf(token) is non-zero only for a
 * token it launched. Any failed read returns null: the verdict is then exactly
 * what it was before.
 */
import "server-only";
import { createPublicClient, getAddress, http, type Address } from "viem";

/** BankrLaunchFactory per GoPlus chain id, read from launch txs on 2026-12-26. */
export const BANKR_FACTORIES: Record<string, { factory: Address; rpc: () => string }> = {
  "4663": {
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427",
    rpc: () => process.env.ROBINHOOD_RPC_URL?.trim() || "https://rpc.mainnet.chain.robinhood.com",
  },
};

const factoryAbi = [
  { type: "function", name: "launcherOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "poolOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "poolManager", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "vestingEscrowOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "hook", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;
const hookAbi = [{ type: "function", name: "hookLens", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const;
const lensAbi = [
  { type: "function", name: "currentFeePips", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "bool" }], outputs: [{ type: "uint24" }] },
] as const;

export interface BankrLaunch {
  factory: Address;
  /** Holders that are launch infrastructure, not sellers: the pool and the vesting escrow. */
  infra: { address: string; role: "pool liquidity (Uniswap v4 PoolManager)" | "creator vesting escrow" }[];
  feePct: number | null;
}

const ZERO = /^0x0{40}$/i;

export async function bankrLaunch(goplusId: string, token: string): Promise<BankrLaunch | null> {
  const cfg = BANKR_FACTORIES[goplusId];
  if (!cfg) return null;
  try {
    const c = createPublicClient({ transport: http(cfg.rpc(), { timeout: 6000 }) });
    const t = getAddress(token);
    const launcher = await c.readContract({ address: cfg.factory, abi: factoryAbi, functionName: "launcherOf", args: [t] });
    if (!launcher || ZERO.test(launcher)) return null;
    const [pm, escrow, poolId, hook] = await Promise.all([
      c.readContract({ address: cfg.factory, abi: factoryAbi, functionName: "poolManager" }).catch(() => null),
      c.readContract({ address: cfg.factory, abi: factoryAbi, functionName: "vestingEscrowOf", args: [t] }).catch(() => null),
      c.readContract({ address: cfg.factory, abi: factoryAbi, functionName: "poolOf", args: [t] }).catch(() => null),
      c.readContract({ address: cfg.factory, abi: factoryAbi, functionName: "hook" }).catch(() => null),
    ]);
    let feePct: number | null = null;
    if (hook && poolId) {
      try {
        const lens = await c.readContract({ address: hook, abi: hookAbi, functionName: "hookLens" });
        const pips = Number(await c.readContract({ address: lens, abi: lensAbi, functionName: "currentFeePips", args: [poolId, false] }));
        feePct = pips >= 0 && pips <= 1_000_000 ? pips / 10_000 : null;
      } catch {
        /* fee unread */
      }
    }
    const infra: BankrLaunch["infra"] = [];
    if (pm && !ZERO.test(pm)) infra.push({ address: pm.toLowerCase(), role: "pool liquidity (Uniswap v4 PoolManager)" });
    if (escrow && !ZERO.test(escrow)) infra.push({ address: escrow.toLowerCase(), role: "creator vesting escrow" });
    return { factory: cfg.factory, infra, feePct };
  } catch {
    return null;
  }
}

/** Top-10 share left once launch infrastructure is taken out. Pure. */
export function top10Excluding(holders: { address: string; percent: number }[], exclude: string[]): number {
  const ex = new Set(exclude.map((a) => a.toLowerCase()));
  return holders
    .filter((h) => !ex.has(h.address.toLowerCase()))
    .slice(0, 10)
    .reduce((n, h) => n + h.percent, 0);
}
