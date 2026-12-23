/**
 * launchpad-origin — was this token launched by a known launchpad factory whose
 * token design has no owner powers, and what trading tax does its pool charge?
 *
 * Why it exists: a token launched minutes ago on Clanker v5 or o1 has no GoPlus
 * owner_address yet, and owner-powers only accepts "no owner on chain" for an
 * ESTABLISHED token. So every fresh launchpad token came back UNKNOWN, the one
 * answer a launchpad integration cannot use. This check settles the owner
 * question for those tokens from the chain, not from a list of token addresses:
 *
 *   1. the launchpad's own factory answers isLaunchToken(token) == true — the
 *      factory records every token it deployed, so a copycat token deployed
 *      elsewhere is not recognised;
 *   2. the factory addresses come from each launchpad's published deployments
 *      (sources below), and the documented token design for those factories is
 *      a fixed-supply ERC-20 with no owner, minter, pauser or upgrade path.
 *
 * The caller still requires the token to have no owner()/getOwner() on chain
 * (pre-trade-gate's `ownerless`) before treating ownership as clean.
 *
 * The trading tax of these launches is taken by the pool's Uniswap v4 hook, not
 * by the token contract, so a sell simulation on the token reports 0% tax. The
 * hook's effectiveFeeRates() gives the real rate, reported alongside.
 *
 * Any failed read returns null: the token is then handled exactly as before
 * (UNKNOWN when ownership was not observed). It never makes a verdict worse.
 */

import "server-only";
import { createPublicClient, getAddress, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "./base-transport";

const client = createPublicClient({ chain: base, transport: baseTransport(8000, true) });

export interface LaunchpadSuite {
  launchpad: string;
  factory: Address;
  hook: Address;
  source: string;
}

/** Base factories with an on-chain isLaunchToken(token) registry. */
export const LAUNCHPAD_SUITES: readonly LaunchpadSuite[] = [
  {
    launchpad: "Clanker v5",
    factory: "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0",
    hook: "0x5E320eA6278107968C119942E57d876c5F922AcC",
    source: "https://github.com/clanker-devco/DOCS/blob/main/references/core-contracts/v5.md",
  },
  {
    launchpad: "o1 Tax v2",
    factory: "0x53C59d8d335681d58F564cF62073fA3C57cF81ee",
    hook: "0x9C7155D7216454D9d894F792c8B5C564F2c66AcC",
    source: "https://docs.o1.exchange/launchpad/reference/launch-contract-suites.json",
  },
  {
    launchpad: "o1 Launchpads",
    factory: "0xfF6ff1DFa6938707Db8dD78D7E74999e8177126f",
    hook: "0xFe97d6f3f59Ec48f2953c702e55e0ca199392aCC",
    source: "https://docs.o1.exchange/launchpad/reference/launch-contract-suites.json",
  },
  {
    launchpad: "o1 Tax v1",
    factory: "0x29CAD997f3cf1aa9CA51E12BE29C09E3E00F119A",
    hook: "0x0F519cB7C904063914c9440CbA55dEEBeb0e6ACc",
    source: "https://docs.o1.exchange/launchpad/reference/launch-contract-suites.json",
  },
] as const;

const factoryAbi = [
  { type: "function", name: "isLaunchToken", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "bool" }] },
  {
    type: "function", name: "creatorRights", stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [{
      name: "rights", type: "tuple", components: [
        { name: "originalCreator", type: "address" }, { name: "currentCreator", type: "address" },
        { name: "pendingCreator", type: "address" }, { name: "creatorFeeRecipient", type: "address" },
        { name: "poolId", type: "bytes32" }, { name: "metadataEditable", type: "bool" },
      ],
    }],
  },
] as const;

const hookAbi = [
  {
    type: "function", name: "effectiveFeeRates", stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }, { name: "isBuy", type: "bool" }],
    outputs: [
      {
        name: "rate", type: "tuple", components: [
          { name: "quoteRate", type: "uint256" }, { name: "burnRate", type: "uint256" },
          { name: "protocolRate", type: "uint256" }, { name: "creatorRate", type: "uint256" },
          { name: "dividendRate", type: "uint256" }, { name: "integratorRate", type: "uint256" },
          { name: "surchargeRate", type: "uint256" },
        ],
      },
      { name: "exactOutputRestricted", type: "bool" },
    ],
  },
] as const;

/**
 * effectiveFeeRates() scale: 1e24 = 100%. Read on chain on 2026-12-23: a 3% launch
 * returns quoteRate 3e22 with protocolRate 5e21 (the documented 0.5% Clanker
 * minimum), a 2% launch 2e22 with the same 5e21.
 */
const FULL = 10n ** 24n;

/** Total tax of one side (quote-currency part plus burned part), in percent.
 *  Null when the value is outside 0–100%, i.e. the scale is not the one above. */
export function taxPct(rate: { quoteRate: bigint; burnRate: bigint }): number | null {
  const total = rate.quoteRate + rate.burnRate;
  if (total < 0n || total > FULL) return null;
  return Number((total * 1_000_000n) / FULL) / 10_000;
}

export interface LaunchpadOrigin {
  launchpad: string;
  factory: Address;
  hook: Address;
  poolId: Hex | null;
  /** Percent, e.g. 3 = 3%. Null when the hook could not be read. */
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  metadataEditable: boolean | null;
  basis: string;
  source: string;
}

export async function launchpadOrigin(address: string): Promise<LaunchpadOrigin | null> {
  let token: Address;
  try {
    token = getAddress(address);
  } catch {
    return null;
  }
  const hits = await Promise.allSettled(
    LAUNCHPAD_SUITES.map((s) => client.readContract({ address: s.factory, abi: factoryAbi, functionName: "isLaunchToken", args: [token] })),
  );
  const idx = hits.findIndex((h) => h.status === "fulfilled" && h.value === true);
  if (idx < 0) return null;
  const suite = LAUNCHPAD_SUITES[idx];

  let poolId: Hex | null = null;
  let metadataEditable: boolean | null = null;
  let buyTaxPct: number | null = null;
  let sellTaxPct: number | null = null;
  try {
    const r = await client.readContract({ address: suite.factory, abi: factoryAbi, functionName: "creatorRights", args: [token] });
    poolId = r.poolId;
    metadataEditable = r.metadataEditable;
    const [buy, sell] = await Promise.all(
      [true, false].map((isBuy) => client.readContract({ address: suite.hook, abi: hookAbi, functionName: "effectiveFeeRates", args: [r.poolId, isBuy] })),
    );
    buyTaxPct = taxPct(buy[0]);
    sellTaxPct = taxPct(sell[0]);
  } catch {
    /* origin stands; the tax is reported as unread */
  }

  return {
    launchpad: suite.launchpad,
    factory: suite.factory,
    hook: suite.hook,
    poolId,
    buyTaxPct,
    sellTaxPct,
    metadataEditable,
    basis: `${suite.launchpad} factory ${suite.factory} answers isLaunchToken(token) = true on Base; tokens from this factory are fixed-supply ERC-20s with no owner, minter, pauser or upgrade path, and their launch liquidity is held by the pool hook`,
    source: suite.source,
  };
}

/** One line for reports: the tax this pool charges and where it is taken. */
export function launchTaxLine(o: LaunchpadOrigin): string {
  if (o.buyTaxPct === null || o.sellTaxPct === null) {
    return `Launched through ${o.launchpad}: its pool charges a trading tax in the Uniswap v4 hook (not in the token), whose current rate could not be read.`;
  }
  return `Launched through ${o.launchpad}: the pool charges a ${o.buyTaxPct}% buy / ${o.sellTaxPct}% sell trading tax in its Uniswap v4 hook (not in the token contract, so a sell simulation shows 0%); quotes for this pool already include it.`;
}
