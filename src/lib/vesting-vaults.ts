/**
 * vesting-vaults — launchpad vesting vaults among a token's holders, and how much
 * of each is still locked.
 *
 * A BaseStonk launch can put the dev buy in a vesting vault created by
 * BaseStonk's LaunchVestingFactory in the launch transaction. Nothing leaves the
 * vault before its cliff; after it, tokens release linearly to the beneficiary.
 * dump-risk counted such a vault as an "unknown contract" that can sell its whole
 * balance (34% of supply on one launch), which overstated the exit risk.
 *
 * Only the part that can leave NOW is dumpable: the vault's releasable()
 * amount. The rest is locked by the vault's own rules (the beneficiary can
 * extend a schedule but cannot shorten it or withdraw early).
 *
 * Recognition is on chain: the factory's vaultOf(token) must name the holder.
 * Source: https://docs.basestonk.io/vesting and /integration/contracts.
 * Any failed read returns nothing, and the holder stays fully dumpable.
 */

import "server-only";
import { createPublicClient, getAddress, type Address } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "./base-transport";

const client = createPublicClient({ chain: base, transport: baseTransport(8000, true) });

/** BaseStonk LaunchVestingFactory on Base. */
export const BASESTONK_VESTING_FACTORY: Address = "0xAAC771d8Cf973131d93a8fAA163E9210289ABfA2";

const factoryAbi = [
  { type: "function", name: "vaultOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "address" }] },
] as const;
const vaultAbi = [
  { type: "function", name: "releasable", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;
const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

export interface VestingVault {
  vault: string; // lowercase
  /** Share of the vault's balance that can leave now (0 = fully locked). */
  releasableShare: number;
  label: string;
  source: string;
}

/** Fraction of `balance` that `releasable` represents, clamped to [0, 1]. */
export function releasableShare(releasable: bigint, balance: bigint): number {
  if (balance <= 0n) return 1;
  if (releasable >= balance) return 1;
  if (releasable <= 0n) return 0;
  return Number((releasable * 1_000_000n) / balance) / 1_000_000;
}

/** The launchpad vesting vault for `token` if it is among `holders`, else null. */
export async function findVestingVault(token: string, holders: string[]): Promise<VestingVault | null> {
  const t = getAddress(token);
  const vault = await client.readContract({ address: BASESTONK_VESTING_FACTORY, abi: factoryAbi, functionName: "vaultOf", args: [t] });
  const v = vault.toLowerCase();
  if (v === "0x0000000000000000000000000000000000000000" || !holders.includes(v)) return null;
  const [releasable, balance] = await Promise.all([
    client.readContract({ address: vault, abi: vaultAbi, functionName: "releasable" }),
    client.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [vault] }),
  ]);
  const share = releasableShare(releasable, balance);
  return {
    vault: v,
    releasableShare: share,
    label:
      share === 0
        ? "BaseStonk dev-buy vesting vault (locked)"
        : `BaseStonk dev-buy vesting vault (${Math.round(share * 100)}% of it releasable now)`,
    source: "BaseStonk LaunchVestingFactory.vaultOf(token) + vault.releasable() on Base; https://docs.basestonk.io/vesting",
  };
}
