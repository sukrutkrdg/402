/**
 * The /swap page's cross-chain tab: which chains and tokens it offers through
 * NEAR Intents, and what an address on each chain looks like.
 *
 * Shared by the page (pickers, inline address checks, "send from wallet") and
 * by /api/swap/quote (which refuses an address that cannot belong to the chain,
 * so nobody gets a deposit address that would pay out to nowhere).
 *
 * EVM token contracts and decimals are pinned here and were checked against
 * 1Click's token list (2026-12-22). The page sends from a wallet only when the
 * quote's origin token is exactly the pinned one.
 */

export type AddressKind = "evm" | "sol" | "btc" | "near" | "tron" | "ton";

export interface CrossToken {
  /** Symbol shown and sent to the quote route (`SYM@chain`). */
  sym: string;
  /** ERC-20 contract on an EVM chain (lowercase); null for the native coin or a non-EVM chain. */
  contract: string | null;
  decimals: number;
}

export interface CrossChain {
  /** 1Click blockchain key, used in `SYM@key`. */
  key: string;
  name: string;
  kind: AddressKind;
  /** EVM chain id, for sending from a connected wallet. */
  evmId?: number;
  tokens: CrossToken[];
}

const native = (sym: string, decimals = 18): CrossToken => ({ sym, contract: null, decimals });
const erc20 = (sym: string, contract: string, decimals: number): CrossToken => ({ sym, contract: contract.toLowerCase(), decimals });
const other = (sym: string, decimals: number): CrossToken => ({ sym, contract: null, decimals });

export const CROSS_CHAINS: CrossChain[] = [
  { key: "base", name: "Base", kind: "evm", evmId: 8453, tokens: [erc20("USDC", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", 6), native("ETH")] },
  { key: "eth", name: "Ethereum", kind: "evm", evmId: 1, tokens: [erc20("USDC", "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", 6), erc20("USDT", "0xdac17f958d2ee523a2206206994597c13d831ec7", 6), native("ETH")] },
  { key: "arb", name: "Arbitrum", kind: "evm", evmId: 42161, tokens: [erc20("USDC", "0xaf88d065e77c8cc2239327c5edb3a432268e5831", 6), native("ETH"), erc20("ARB", "0x912ce59144191c1204e64559fe8253a0e49e6548", 18)] },
  { key: "op", name: "Optimism", kind: "evm", evmId: 10, tokens: [erc20("USDC", "0x0b2c639c533813f4aa9d7837caf62653d097ff85", 6), native("ETH"), erc20("OP", "0x4200000000000000000000000000000000000042", 18)] },
  { key: "bsc", name: "BNB Chain", kind: "evm", evmId: 56, tokens: [erc20("USDC", "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", 18), erc20("USDT", "0x55d398326f99059ff775485246999027b3197955", 18), native("BNB")] },
  { key: "pol", name: "Polygon", kind: "evm", evmId: 137, tokens: [erc20("USDC", "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", 6), erc20("USDT", "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", 6), native("POL")] },
  { key: "avax", name: "Avalanche", kind: "evm", evmId: 43114, tokens: [erc20("USDC", "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", 6), erc20("USDT", "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7", 6), native("AVAX")] },
  { key: "sol", name: "Solana", kind: "sol", tokens: [other("SOL", 9), other("USDC", 6), other("USDT", 6)] },
  { key: "btc", name: "Bitcoin", kind: "btc", tokens: [other("BTC", 8)] },
  { key: "near", name: "NEAR", kind: "near", tokens: [other("NEAR", 24), other("USDC", 6), other("USDT", 6)] },
  { key: "tron", name: "Tron", kind: "tron", tokens: [other("USDT", 6)] },
  { key: "ton", name: "TON", kind: "ton", tokens: [other("USDT", 6)] },
];

export const crossParam = (chain: string, sym: string) => `${sym}@${chain}`;

/** The chain and token a `SYM@chain` value names on this page, or null. */
export function crossAsset(param: string | null | undefined): { chain: CrossChain; token: CrossToken } | null {
  const [sym, key] = String(param || "").trim().split("@");
  const chain = CROSS_CHAINS.find((c) => c.key === (key || "").toLowerCase());
  const token = chain?.tokens.find((t) => t.sym.toUpperCase() === (sym || "").toUpperCase());
  return chain && token ? { chain, token } : null;
}

const ADDRESS: Record<AddressKind, { re: RegExp; hint: string }> = {
  evm: { re: /^0x[0-9a-fA-F]{40}$/, hint: "0x… (42 characters)" },
  sol: { re: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, hint: "a Solana address (base58)" },
  btc: { re: /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/, hint: "bc1…, 1… or 3…" },
  near: { re: /^([0-9a-f]{64}|0x[0-9a-f]{40}|(?=.{2,64}$)[a-z0-9]+([_-][a-z0-9]+)*(\.[a-z0-9]+([_-][a-z0-9]+)*)*\.(near|tg))$/, hint: "alice.near or a 64-hex account" },
  tron: { re: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, hint: "T… (34 characters)" },
  ton: { re: /^([EUk0]Q[A-Za-z0-9_-]{46}|-?[0-9]:[0-9a-fA-F]{64})$/, hint: "UQ… or EQ…" },
};

export const addressHint = (kind: AddressKind) => ADDRESS[kind].hint;

/** Why `addr` cannot be an address on `chain`, or null when it fits. */
export function addressProblem(chain: CrossChain, addr: string): string | null {
  const a = addr.trim();
  if (!a) return `Enter your ${chain.name} address`;
  return ADDRESS[chain.kind].re.test(a) ? null : `Not a ${chain.name} address: expected ${ADDRESS[chain.kind].hint}`;
}
