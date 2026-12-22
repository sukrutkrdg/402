/**
 * The EVM chain table: one entry per chain the safe-swap path can serve beyond
 * Base and Arbitrum. Adding a chain is one entry here plus a paid verification
 * call; evm-swap.ts and catalog/evm.ts build the services from this table.
 *
 * Every field below was checked on-chain on 2026-12-22 through a public RPC:
 *  - majors: symbol() and decimals() read from each contract;
 *  - lcx: LCX Liberty DEX's router (0x…b1ae06…56f0, 315 bytes) and fee contract
 *    (0xa21c…63ce, core() = the router) exist at their Base addresses on
 *    Ethereum and Optimism, and have NO code on BNB Chain and Polygon, so LCX
 *    is off there and the guard accepts only 0x;
 *  - 0x's AllowanceHolder (0x…1ff3…2734) has code on all four;
 *  - GoPlus token_security answers for chain ids 1, 10, 56 and 137.
 *
 * `listed: false` keeps a chain's services callable but out of the public
 * catalog until a real paid call on production has returned GO with every
 * guard check passing. Flip it only after that call.
 */

import type { Chain } from "viem";
import { bsc, mainnet, optimism, polygon } from "viem/chains";

const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

export interface EvmChainDef {
  id: number;
  /** Response key and service-id prefix source: "ethereum", "optimism", "bsc", "polygon". */
  key: string;
  /** Service id prefix: eth-safe-swap, op-safe-swap… */
  prefix: string;
  name: string;
  viem: Chain;
  /** Env var that overrides the RPC; the public fallback is used without it. */
  rpcEnv: string;
  rpcFallback: string;
  /** GoPlus token_security chain id. */
  goplusId: string;
  /** LCX Liberty DEX contracts found on-chain at their Base addresses. */
  lcx: boolean;
  majors: Record<string, { address: string; decimals: number }>;
  display?: Record<string, string>;
  usdStables: string[];
  examples: string;
  /** Example non-major token for docs (a well-known, verified contract). */
  exampleToken: { symbol: string; address: string };
  /** Shown in the public catalog. false until verified with a paid production call. */
  listed: boolean;
}

export const EVM_CHAINS: EvmChainDef[] = [
  {
    id: 1,
    key: "ethereum",
    prefix: "eth",
    name: "Ethereum",
    viem: mainnet,
    rpcEnv: "ETHEREUM_RPC_URL",
    rpcFallback: "https://ethereum-rpc.publicnode.com",
    goplusId: "1",
    lcx: true,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
      USDC: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
      USDT: { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
      DAI: { address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 },
      WBTC: { address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", decimals: 8 },
      LINK: { address: "0x514910771AF9Ca656af840dff83E8264EcF986CA", decimals: 18 },
    },
    usdStables: ["USDC", "USDT", "DAI"],
    examples: "ETH, USDC, USDT, WETH, WBTC, LINK…",
    exampleToken: { symbol: "LINK", address: "0x514910771AF9Ca656af840dff83E8264EcF986CA" },
    listed: false,
  },
  {
    id: 10,
    key: "optimism",
    prefix: "op",
    name: "Optimism",
    viem: optimism,
    rpcEnv: "OPTIMISM_RPC_URL",
    rpcFallback: "https://optimism-rpc.publicnode.com",
    goplusId: "10",
    lcx: true,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
      USDC: { address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
      USDT: { address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", decimals: 6 },
      DAI: { address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", decimals: 18 },
      WBTC: { address: "0x68f180fcCe6836688e9084f035309E29Bf0A2095", decimals: 8 },
      OP: { address: "0x4200000000000000000000000000000000000042", decimals: 18 },
    },
    usdStables: ["USDC", "USDT", "DAI"],
    examples: "ETH, USDC, USDT, WETH, WBTC, OP…",
    exampleToken: { symbol: "OP", address: "0x4200000000000000000000000000000000000042" },
    listed: false,
  },
  {
    id: 56,
    key: "bsc",
    prefix: "bsc",
    name: "BNB Chain",
    viem: bsc,
    rpcEnv: "BSC_RPC_URL",
    rpcFallback: "https://bsc-rpc.publicnode.com",
    goplusId: "56",
    lcx: false,
    majors: {
      BNB: { address: NATIVE, decimals: 18 },
      WBNB: { address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", decimals: 18 },
      USDT: { address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18 },
      USDC: { address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
      BTCB: { address: "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c", decimals: 18 },
      CAKE: { address: "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82", decimals: 18 },
    },
    display: { CAKE: "Cake" },
    usdStables: ["USDT", "USDC"],
    examples: "BNB, USDT, USDC, WBNB, BTCB, CAKE…",
    exampleToken: { symbol: "CAKE", address: "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82" },
    listed: false,
  },
  {
    id: 137,
    key: "polygon",
    prefix: "polygon",
    name: "Polygon",
    viem: polygon,
    rpcEnv: "POLYGON_RPC_URL",
    rpcFallback: "https://polygon-bor-rpc.publicnode.com",
    goplusId: "137",
    lcx: false,
    majors: {
      POL: { address: NATIVE, decimals: 18 },
      WPOL: { address: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", decimals: 18 },
      USDC: { address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
      "USDC.E": { address: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", decimals: 6 },
      USDT: { address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6 },
      WETH: { address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", decimals: 18 },
      WBTC: { address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6", decimals: 8 },
      DAI: { address: "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063", decimals: 18 },
    },
    display: { "USDC.E": "USDC.e" },
    usdStables: ["USDC", "USDC.E", "USDT", "DAI"],
    examples: "POL, USDC, USDT, WETH, WBTC, DAI…",
    exampleToken: { symbol: "WBTC", address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6" },
    listed: false,
  },
];

export const evmChain = (key: string) => EVM_CHAINS.find((c) => c.key === key);
