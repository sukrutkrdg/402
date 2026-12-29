/**
 * Builds a 402 Guard policy file from a few choices. Runs in the visitor's
 * browser: nothing here talks to a server. The chain data (tokens, price feeds,
 * swap contracts) comes from the example policies the guard itself ships, and
 * test/guard-policy-builder.test.ts loads every result with the guard's own reader.
 */
import { isAddress } from "viem";
import arbitrum from "../../guard/examples/arbitrum.json";
import avalanche from "../../guard/examples/avalanche.json";
import base from "../../guard/examples/base.json";
import berachain from "../../guard/examples/berachain.json";
import bnb from "../../guard/examples/bnb.json";
import ethereum from "../../guard/examples/ethereum.json";
import linea from "../../guard/examples/linea.json";
import optimism from "../../guard/examples/optimism.json";
import polygon from "../../guard/examples/polygon.json";
import robinhood from "../../guard/examples/robinhood.json";
import scroll from "../../guard/examples/scroll.json";
import solana from "../../guard/examples/solana.json";
import sonic from "../../guard/examples/sonic.json";
import unichain from "../../guard/examples/unichain.json";
import worldchain from "../../guard/examples/worldchain.json";
import xlayer from "../../guard/examples/xlayer.json";

interface Limits { maxUsd: number; dailyUsd: number }
export interface GuardPolicy {
  chain?: string;
  chainId?: number;
  priceChainId?: number;
  tokens: { symbol: string; address?: string; mint?: string }[];
  payees: string[];
  payments?: Limits;
  x402?: Limits & { token: string };
  approvals?: { spenders: string[]; maxUsd: number };
  swaps?: Limits & { router?: string; lcx?: boolean; zeroEx?: boolean; maxSlippageBps: number };
  maxGasUsd?: number;
  maxFeeUsd?: number;
  tokenCheck?: { url: string };
}

/** `priceRpc`: the other network whose RPC address the guard needs to read prices. */
export const GUARD_CHAINS: { id: string; name: string; example: GuardPolicy; priceRpc?: string }[] = [
  { id: "base", name: "Base", example: base },
  { id: "solana", name: "Solana", example: solana, priceRpc: "Ethereum" },
  { id: "ethereum", name: "Ethereum", example: ethereum },
  { id: "arbitrum", name: "Arbitrum", example: arbitrum },
  { id: "optimism", name: "Optimism", example: optimism },
  { id: "polygon", name: "Polygon", example: polygon },
  { id: "bnb", name: "BNB Chain", example: bnb },
  { id: "avalanche", name: "Avalanche", example: avalanche },
  { id: "linea", name: "Linea", example: linea },
  { id: "scroll", name: "Scroll", example: scroll },
  { id: "unichain", name: "Unichain", example: unichain },
  { id: "sonic", name: "Sonic", example: sonic },
  { id: "berachain", name: "Berachain", example: berachain, priceRpc: "Monad" },
  { id: "worldchain", name: "World Chain", example: worldchain, priceRpc: "Ethereum" },
  { id: "robinhood", name: "Robinhood Chain", example: robinhood },
  { id: "xlayer", name: "X Layer", example: xlayer },
];

/** The form's fields, as typed. */
export interface GuardChoices {
  chain: string;
  payees: string;
  payMax: string;
  payDaily: string;
  x402: boolean;
  x402Max: string;
  x402Daily: string;
  swaps: boolean;
  swapMax: string;
  swapDaily: string;
  slippagePct: string;
  feeMax: string;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A Solana address is base58 text for exactly 32 bytes. */
function isSolanaAddress(text: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return false;
  let n = 0n;
  for (const c of text) n = n * 58n + BigInt(B58.indexOf(c));
  const zeros = /^1*/.exec(text)![0].length;
  return zeros + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === 32;
}

/** Returns the policy, or the problems to fix. Never repeats what was typed: it may be a key pasted by mistake. */
export function buildGuardPolicy(c: GuardChoices): { policy: GuardPolicy; errors: [] } | { policy: null; errors: string[] } {
  const chain = GUARD_CHAINS.find((x) => x.id === c.chain);
  if (!chain) return { policy: null, errors: ["Pick a network."] };
  const { example } = chain;
  const errors: string[] = [];

  const amount = (text: string, name: string) => {
    const t = text.trim();
    if (/^\d{1,9}(\.\d{1,6})?$/.test(t)) return Number(t);
    errors.push(`${name}: write a number, such as 25 or 0.5.`);
    return 0;
  };
  const limits = (max: string, daily: string, name: string): Limits => {
    const before = errors.length;
    const l = { maxUsd: amount(max, `${name}, one at a time`), dailyUsd: amount(daily, `${name}, 24 hours`) };
    if (errors.length === before && l.dailyUsd < l.maxUsd) errors.push(`${name}: the 24-hour limit is lower than the limit for one.`);
    return l;
  };

  const solanaChain = example.chain === "solana";
  const known = new Set(example.tokens.map((t) => (t.mint ?? t.address ?? "").toLowerCase()));
  const payees: string[] = [];
  for (const [i, line] of c.payees.split(/[\s,;]+/).filter(Boolean).entries()) {
    if (!(solanaChain ? isSolanaAddress(line) : isAddress(line))) errors.push(`Address ${i + 1} is not a valid ${chain.name} address. Copy it again in full.`);
    else if (known.has(line.toLowerCase())) errors.push(`Address ${i + 1} is a token contract, not someone to pay.`);
    else if (!payees.some((p) => (solanaChain ? p === line : p.toLowerCase() === line.toLowerCase()))) payees.push(line);
  }

  const policy: GuardPolicy = structuredClone(example);
  policy.payees = payees;
  policy.payments = limits(c.payMax, c.payDaily, "Payments");
  if (policy.x402 && c.x402) Object.assign(policy.x402, limits(c.x402Max, c.x402Daily, "x402 payments"));
  else delete policy.x402;
  if (policy.swaps && c.swaps) {
    Object.assign(policy.swaps, limits(c.swapMax, c.swapDaily, "Swaps"));
    const pct = amount(c.slippagePct, "Worst price");
    if (pct > 10) errors.push("Worst price: 10% is the highest the guard accepts.");
    policy.swaps.maxSlippageBps = Math.round(pct * 100);
    if (policy.approvals) policy.approvals.maxUsd = policy.swaps.maxUsd;
  } else {
    // Approvals and token checks only serve swaps here.
    delete policy.swaps;
    delete policy.approvals;
    delete policy.tokenCheck;
  }
  policy[solanaChain ? "maxFeeUsd" : "maxGasUsd"] = amount(c.feeMax, "Network fee");

  return errors.length ? { policy: null, errors } : { policy, errors: [] };
}

export const defaultChoices = (chain: string): GuardChoices => {
  const e = GUARD_CHAINS.find((x) => x.id === chain)!.example;
  return {
    chain,
    payees: "",
    payMax: "10",
    payDaily: "50",
    x402: Boolean(e.x402),
    x402Max: "0.5",
    x402Daily: "5",
    swaps: Boolean(e.swaps),
    swapMax: "25",
    swapDaily: "100",
    slippagePct: "2",
    feeMax: String(e.maxGasUsd ?? e.maxFeeUsd ?? 1),
  };
};
