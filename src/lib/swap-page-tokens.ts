import { crossAsset } from "./cross-chain-page";

/**
 * What the /swap page offers. The page's free quote routes accept only these,
 * so they serve the page and are not a free copy of the paid base-swap and
 * near-swap endpoints (which take any token).
 */
export const BASE_PAGE_TOKENS = ["USDC", "ETH", "WETH", "cbBTC", "SOL", "AERO", "DAI", "EURC", "cbETH"] as const;

/** Display data for the /swap token picker and balances (client-safe; mirrors BASE_MAJORS in base-swap.ts). */
export const BASE_PAGE_TOKEN_INFO: Record<(typeof BASE_PAGE_TOKENS)[number], { name: string; address: `0x${string}` | null; decimals: number; hue: number }> = {
  USDC: { name: "USD Coin", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, hue: 215 },
  ETH: { name: "Ether", address: null, decimals: 18, hue: 230 },
  WETH: { name: "Wrapped Ether", address: "0x4200000000000000000000000000000000000006", decimals: 18, hue: 250 },
  cbBTC: { name: "Coinbase Wrapped BTC", address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", decimals: 8, hue: 35 },
  SOL: { name: "Solana (Base Bridge)", address: "0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82", decimals: 9, hue: 275 },
  AERO: { name: "Aerodrome", address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631", decimals: 18, hue: 200 },
  DAI: { name: "Dai", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18, hue: 45 },
  EURC: { name: "Euro Coin", address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", decimals: 6, hue: 190 },
  cbETH: { name: "Coinbase Wrapped Staked ETH", address: "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22", decimals: 18, hue: 220 },
};

export const NEAR_PAGE_ASSETS = [
  { v: "USDC", label: "USDC · NEAR" },
  { v: "USDT", label: "USDT · NEAR" },
  { v: "NEAR", label: "NEAR" },
  { v: "USDC@base", label: "USDC · Base" },
  { v: "ETH@base", label: "ETH · Base" },
  { v: "ETH@eth", label: "ETH · Ethereum" },
  { v: "USDC@eth", label: "USDC · Ethereum" },
  { v: "USDC@arb", label: "USDC · Arbitrum" },
  { v: "BTC@btc", label: "BTC · Bitcoin" },
  { v: "SOL@sol", label: "SOL · Solana" },
  { v: "USDC@sol", label: "USDC · Solana" },
] as const;

const lower = (xs: readonly string[]) => new Set(xs.map((x) => x.toLowerCase()));
const BASE_SET = lower(BASE_PAGE_TOKENS);
const NEAR_SET = lower(NEAR_PAGE_ASSETS.map((a) => a.v));

export const onBasePage = (t: string | null | undefined) => BASE_SET.has((t || "").trim().toLowerCase());
/** The cross-chain tab's assets: the old short list, or any chain/token of CROSS_CHAINS. */
export const onNearPage = (t: string | null | undefined) => NEAR_SET.has((t || "").trim().toLowerCase()) || crossAsset(t) !== null;

/** Quotes the free page routes hand out per day in total, across all callers. */
export const PAGE_QUOTES_PER_DAY = 2000;
