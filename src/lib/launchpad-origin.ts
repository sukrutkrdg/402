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

/** Total tax of one side (quote-currency part plus burned part, plus any
 *  launch-time anti-sniper surcharge — charged on top, exactly when a fresh
 *  token is checked), in percent.
 *  Null when the base rate is outside 0–100%, i.e. the scale is not the one above.
 *  A surcharge that takes a valid base rate past 100% is a real reading: 100. */
export function taxPct(rate: { quoteRate: bigint; burnRate: bigint; surchargeRate?: bigint }): number | null {
  const base = rate.quoteRate + rate.burnRate;
  const surcharge = rate.surchargeRate ?? 0n;
  if (base < 0n || base > FULL || surcharge < 0n || surcharge > FULL) return null;
  const total = base + surcharge > FULL ? FULL : base + surcharge;
  return Number((total * 1_000_000n) / FULL) / 10_000;
}

// ---- Zora coins ----
// The Zora factory records every coin it deploys: getVersionForDeployedCoin(coin)
// is non-zero only for those (0 = not deployed by this factory).
// Source: github.com/ourzora/zora-protocol packages/coins-deployments/addresses/8453.json
export const ZORA_FACTORY: Address = "0x777777751622c0d3258f214F9DF38E35BF45baF3";
const zoraFactoryAbi = [
  { type: "function", name: "getVersionForDeployedCoin", stateMutability: "view", inputs: [{ name: "coin", type: "address" }], outputs: [{ type: "uint8" }] },
] as const;

// ---- BaseStonk launches ----
// No on-chain registry function; the launch transaction is the proof. BaseStonk's
// index names the launch tx, and the tx receipt must carry an event from one of
// BaseStonk's published Base launchers that names this token. A token that only
// copies a BaseStonk name has no such event.
// Source: https://docs.basestonk.io/integration/contracts (every launcher that has
// ever launched on Base, current and retired).
export const BASESTONK_LAUNCHERS: readonly Address[] = [
  "0x4BC0E8c2caaB145612956652A5668864FfcC7AF7", // AdvancedLauncherV7 (current)
  "0xEb743E4D89fBE31F5145EbC189A19E1b71dE4E3b", // AdvancedLauncherB20V6B (current B20 rail)
  "0x80459E17eC8269f058152169e58022a70ed9F1fa", // V6
  "0xAE31b51460dA9C7Cbf906CbaF39Ba55e47c3De42", // V5C
  "0x1b6ceC29F67F17E484363bb9343D3F38c6A1003E", // V5B
  "0xF505085d8db742FC0053897AC7B9B1Fa6b64d3eB", // V5
  "0x5263E7264c817909893Aa9a00Dc2f4B433040fc1", // V4
  "0xDE15bf7592970e2458239a308CDF727e8780C62A", // V3
  "0x74655F443D25c5d401a582c68dEA02ACd170E12f", // V2
  "0x445F7d3533f956FE25eAF55EbadF3d2aDE153151", // B20 v6
  "0x7DEa3Db7988f0c70E6D51920BAE8cAFBe943e6D5", // B20 v1
];
const BASESTONK_API = "https://api.basestonk.io/api/v1/launchpad/tokens";

export interface LaunchpadOrigin {
  launchpad: string;
  /** The factory / launcher whose record proves the origin. */
  factory: Address;
  hook: Address | null;
  poolId: Hex | null;
  /** Percent, e.g. 3 = 3%. Null when not read or not applicable. */
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  /** Where the tax figures come from (on-chain hook, or the launchpad's own index). */
  taxSource: string | null;
  metadataEditable: boolean | null;
  basis: string;
  /** Launchpad-specific facts a trader should know, reported as context. */
  context: string | null;
  /** The token contract has no owner at all by design, whatever owner_address a feed reports. */
  ownerlessByDesign?: boolean;
  source: string;
}

async function fromRegistrySuites(token: Address): Promise<LaunchpadOrigin | null> {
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
    taxSource: buyTaxPct !== null ? "pool hook effectiveFeeRates() on chain" : null,
    metadataEditable,
    basis: `${suite.launchpad} factory ${suite.factory} answers isLaunchToken(token) = true on Base; tokens from this factory are fixed-supply ERC-20s with no owner, minter, pauser or upgrade path, and their launch liquidity is held by the pool hook`,
    context: null,
    source: suite.source,
  };
}

async function fromZora(token: Address): Promise<LaunchpadOrigin | null> {
  const version = await client.readContract({ address: ZORA_FACTORY, abi: zoraFactoryAbi, functionName: "getVersionForDeployedCoin", args: [token] });
  if (!version) return null;
  return {
    launchpad: "Zora",
    factory: ZORA_FACTORY,
    hook: null,
    poolId: null,
    buyTaxPct: null,
    sellTaxPct: null,
    taxSource: null,
    metadataEditable: true,
    basis: `the Zora factory ${ZORA_FACTORY} records this coin (getVersionForDeployedCoin = ${version}); Zora coins have a fixed supply minted once at deploy and no mint, pause or blocklist function`,
    context: "Zora coin owners can change the payout recipient and metadata, and can move the pool's liquidity only to a hook upgrade Zora itself has registered; none of these touches holders' balances.",
    source: "https://github.com/ourzora/zora-protocol/tree/main/packages/coins",
  };
}

/** A log names the token if the token address is one of its topics or a 32-byte word of its data. */
export function logNamesToken(log: { topics: readonly Hex[]; data: Hex }, token: Address): boolean {
  const word = token.slice(2).toLowerCase().padStart(64, "0");
  if (log.topics.some((t) => t.slice(2).toLowerCase() === word)) return true;
  const data = log.data.slice(2).toLowerCase();
  for (let i = 0; i + 64 <= data.length; i += 64) if (data.slice(i, i + 64) === word) return true;
  return false;
}

// BaseStonk is asked about every token a safety call sees, and nearly all are
// not BaseStonk launches: remember each answer per instance for 10 minutes
// (in memory only — never KV). Errors are not cached.
const BASESTONK_TTL_MS = 10 * 60_000;
const BASESTONK_MAX = 2000;
const baseStonkMemo = new Map<string, { at: number; v: LaunchpadOrigin | null }>();
export async function baseStonkCached(token: Address, now = Date.now()): Promise<LaunchpadOrigin | null> {
  const k = token.toLowerCase();
  const hit = baseStonkMemo.get(k);
  if (hit && now - hit.at < BASESTONK_TTL_MS) return hit.v;
  // One overall limit (API 5 s + receipt read up to 8 s could add 13 s to every verdict):
  // past 6 s this is "not shown to be a BaseStonk launch", and that is not cached (audit 2026-12-24).
  const TIMEOUT = Symbol("timeout");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const raced = await Promise.race([
    fromBaseStonk(token),
    new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), 6000);
    }),
  ]).finally(() => clearTimeout(timer));
  if (raced === TIMEOUT) return null;
  const v = raced;
  if (baseStonkMemo.size >= BASESTONK_MAX) baseStonkMemo.delete(baseStonkMemo.keys().next().value!);
  baseStonkMemo.set(k, { at: now, v });
  return v;
}

async function fromBaseStonk(token: Address): Promise<LaunchpadOrigin | null> {
  const res = await fetch(`${BASESTONK_API}/${token.toLowerCase()}?chain=base`, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
  if (!res.ok) return null;
  const rec = (await res.json()) as Record<string, unknown>;
  const row = (rec.token && typeof rec.token === "object" ? rec.token : rec) as Record<string, unknown>;
  const txHash = typeof row.txHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(row.txHash) ? (row.txHash as Hex) : null;
  if (!txHash || String(row.address ?? "").toLowerCase() !== token.toLowerCase()) return null;

  // The proof: an event from a published BaseStonk launcher, in that tx, naming this token.
  const receipt = await client.getTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") return null;
  const launchers = new Set(BASESTONK_LAUNCHERS.map((a) => a.toLowerCase()));
  const log = receipt.logs.find((l) => launchers.has(l.address.toLowerCase()) && logNamesToken(l, token));
  if (!log) return null;
  // And the token was born in that tx: its own mint (Transfer from 0x0). A launcher event
  // that merely mentions an older token (a buy, a fee claim) is not a launch (audit 2026-12-24).
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const ZERO_WORD = "0x" + "0".repeat(64);
  const minted = receipt.logs.some(
    (l) => l.address.toLowerCase() === token.toLowerCase() && l.topics[0]?.toLowerCase() === TRANSFER && l.topics[1]?.toLowerCase() === ZERO_WORD,
  );
  if (!minted) return null;

  const bps = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10_000 ? v / 100 : null);
  const buyTaxPct = bps(row.buyTaxBps ?? row.taxBps);
  const sellTaxPct = bps(row.sellTaxBps ?? row.taxBps);
  return {
    launchpad: "BaseStonk",
    factory: getAddress(log.address),
    hook: null,
    poolId: null,
    buyTaxPct,
    sellTaxPct,
    taxSource: buyTaxPct !== null ? "BaseStonk index (the launch's published buyTaxBps / sellTaxBps)" : null,
    metadataEditable: null,
    basis: `BaseStonk launcher ${getAddress(log.address)} emitted the launch event for this token in tx ${txHash}; per BaseStonk's contracts the tax cannot be changed, trading cannot be paused, no wallet can be blocked, no tokens can be minted, and the launcher, hook and token cannot be upgraded`,
    context: "BaseStonk pools open as single-sided liquidity above the launch price: while the token trades near that price, one very large sell can be refused whole; smaller sells go through.",
    source: "https://docs.basestonk.io/integration/contracts",
  };
}

// ---- Bankr Hook (bankr_v4) launches ----
// BankrLaunchFactory records every token it launched: launcherOf(token) is the
// launching wallet, zero for anything else. Verified sources (Sourcify, 8453):
// BankrLaunchToken has no owner(), mint, tax, pause or blocklist function; its
// only admin is metadata, and a "controller" (Bankr) that can only lift the
// launch-day 2% wallet cap. GoPlus reports the factory owner as owner_address.
// Fee read on chain 2026-12-26: BankrHookLens.currentFeePips(poolId, isBuy) =
// 17,500 pips (1e6 = 100%) = the 1.75% Bankr documents.
// Source: github.com/BankrBot/skills bankr/references/token-deployment.md
export const BANKR_LAUNCH_FACTORY: Address = "0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E";
export const BANKR_HOOK: Address = "0xf8Df392d399aF9c1235B02e5df8c56fEdb7978Cc";
export const BANKR_HOOK_LENS: Address = "0xDdD53dEE69C7183dE68e54A1926Fc7BDA6fF7aCb";
const bankrFactoryAbi = [
  { type: "function", name: "launcherOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "poolOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "bytes32" }] },
] as const;
const bankrLensAbi = [
  { type: "function", name: "currentFeePips", stateMutability: "view", inputs: [{ name: "poolId", type: "bytes32" }, { name: "isBuy", type: "bool" }], outputs: [{ type: "uint24" }] },
] as const;
const bankrTokenAbi = [
  { type: "function", name: "capEnd", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "capDisabled", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
] as const;

/** Pips (1e6 = 100%) to percent; null outside 0–100%. Pure. */
export function pipsPct(pips: number): number | null {
  return Number.isFinite(pips) && pips >= 0 && pips <= 1_000_000 ? pips / 10_000 : null;
}

/** The launch-day wallet cap line, or null once it has ended. Pure. */
export function bankrCapLine(capEnd: bigint | null, capDisabled: boolean | null, nowSec = Math.floor(Date.now() / 1000)): string | null {
  if (capEnd === null || capDisabled === true || Number(capEnd) <= nowSec) return null;
  const h = Math.max(1, Math.round((Number(capEnd) - nowSec) / 3600));
  return `Launch-day wallet cap: no wallet may hold more than 2% of supply for about ${h} more hour${h === 1 ? "" : "s"}; a buy above that reverts (nothing is lost but gas).`;
}

async function fromBankr(token: Address): Promise<LaunchpadOrigin | null> {
  const launcher = await client.readContract({ address: BANKR_LAUNCH_FACTORY, abi: bankrFactoryAbi, functionName: "launcherOf", args: [token] });
  if (!launcher || /^0x0{40}$/i.test(launcher)) return null;
  let poolId: Hex | null = null;
  let buyTaxPct: number | null = null;
  let sellTaxPct: number | null = null;
  let cap: string | null = null;
  try {
    poolId = await client.readContract({ address: BANKR_LAUNCH_FACTORY, abi: bankrFactoryAbi, functionName: "poolOf", args: [token] });
    const [buy, sell] = await Promise.all(
      [true, false].map((isBuy) => client.readContract({ address: BANKR_HOOK_LENS, abi: bankrLensAbi, functionName: "currentFeePips", args: [poolId!, isBuy] })),
    );
    buyTaxPct = pipsPct(Number(buy));
    sellTaxPct = pipsPct(Number(sell));
  } catch {
    /* origin stands; the fee is reported as unread */
  }
  try {
    const [capEnd, capDisabled] = await Promise.all([
      client.readContract({ address: token, abi: bankrTokenAbi, functionName: "capEnd" }),
      client.readContract({ address: token, abi: bankrTokenAbi, functionName: "capDisabled" }),
    ]);
    cap = bankrCapLine(capEnd, capDisabled);
  } catch {
    /* no cap line */
  }
  return {
    launchpad: "Bankr Hook",
    factory: BANKR_LAUNCH_FACTORY,
    hook: BANKR_HOOK,
    poolId,
    buyTaxPct,
    sellTaxPct,
    taxSource: buyTaxPct !== null ? "BankrHookLens currentFeePips() on chain" : null,
    metadataEditable: null,
    basis: `BankrLaunchFactory ${BANKR_LAUNCH_FACTORY} records this token (launcherOf = ${getAddress(launcher)}) on Base; BankrLaunchToken is a fixed 100B-supply ERC-20 with no owner, mint, tax, pause or blocklist function (verified source)`,
    context: [
      "Bankr Hook launch: 1.75% fee on every trade, taken by the pool hook in the quote token; creator allocations (if any) vest over a year.",
      cap,
    ].filter(Boolean).join(" "),
    ownerlessByDesign: true,
    source: "https://github.com/BankrBot/skills/blob/main/bankr/references/token-deployment.md",
  };
}

/**
 * The first launchpad that recognises this token, or null. Every source is read
 * independently; a failed read is treated as "not recognised".
 */
export async function launchpadOrigin(address: string): Promise<LaunchpadOrigin | null> {
  let token: Address;
  try {
    token = getAddress(address);
  } catch {
    return null;
  }
  const [registry, zora, bankr, baseStonk] = await Promise.allSettled([fromRegistrySuites(token), fromZora(token), fromBankr(token), baseStonkCached(token)]);
  for (const r of [registry, zora, bankr, baseStonk]) if (r.status === "fulfilled" && r.value) return r.value;
  return null;
}

/** One line for reports: the launchpad, its tax (if any) and where it is taken. */
/**
 * The pool tax gates like a token tax (pre-trade-gate: sell tax >=20% is a risk,
 * >=50% a STOP). It lives in the hook, so the token sell simulation reads 0%;
 * listing a 60% hook tax under "positives" let such a launch come back SAFE
 * (audit 2026-12-23).
 */
export const LAUNCH_TAX_RISK_PCT = 20;
export const LAUNCH_TAX_STOP_PCT = 50;
export function launchTaxGate(o: LaunchpadOrigin): { status: "ok" | "unread" | "risk" | "stop"; reason: string } {
  if (o.launchpad === "Zora") return { status: "ok", reason: launchTaxLine(o) };
  // One readable side is enough to refuse on; both are needed to clear.
  const worst = Math.max(o.buyTaxPct ?? 0, o.sellTaxPct ?? 0);
  const side = (n: number | null) => (n === null ? "unread" : `${n}%`);
  const where = `${o.launchpad} pool tax ${side(o.buyTaxPct)} buy / ${side(o.sellTaxPct)} sell (Uniswap v4 hook)`;
  if (worst >= LAUNCH_TAX_STOP_PCT) return { status: "stop", reason: `extreme ${where}` };
  if (worst >= LAUNCH_TAX_RISK_PCT) return { status: "risk", reason: `high ${where}` };
  if (o.buyTaxPct === null || o.sellTaxPct === null) return { status: "unread", reason: launchTaxLine(o) };
  return { status: "ok", reason: launchTaxLine(o) };
}

export function launchTaxLine(o: LaunchpadOrigin): string {
  if (o.launchpad === "Zora") {
    return "Launched through Zora: recorded by the Zora coin factory; the pool's trading fee is part of any quote for it.";
  }
  if (o.buyTaxPct === null || o.sellTaxPct === null) {
    return `Launched through ${o.launchpad}: its pool charges a trading tax in the Uniswap v4 hook (not in the token), whose current rate could not be read.`;
  }
  return `Launched through ${o.launchpad}: the pool charges a ${o.buyTaxPct}% buy / ${o.sellTaxPct}% sell trading tax in its Uniswap v4 hook (not in the token contract, so a sell simulation shows 0%); quotes for this pool already include it.`;
}
