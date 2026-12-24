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
import { avalanche, berachain, bsc, linea, mainnet, optimism, polygon, robinhood, scroll, sonic, unichain, worldchain } from "viem/chains";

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
    listed: true,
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
    listed: true,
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
    listed: true,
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
    listed: true,
  },
  // Batch 2 (2026-12-22): 0x AllowanceHolder code, GoPlus token_security and every major's
  // symbol/decimals checked on-chain. LCX Liberty DEX has no code at its Base addresses on any
  // of them, so they route through 0x only.
  {
    id: 43114,
    key: "avalanche",
    prefix: "avax",
    name: "Avalanche",
    viem: avalanche,
    rpcEnv: "AVALANCHE_RPC_URL",
    rpcFallback: "https://avalanche-c-chain-rpc.publicnode.com",
    goplusId: "43114",
    lcx: false,
    majors: {
      AVAX: { address: NATIVE, decimals: 18 },
      WAVAX: { address: "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7", decimals: 18 },
      USDC: { address: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", decimals: 6 },
      USDT: { address: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7", decimals: 6 },
      "WETH.E": { address: "0x49D5c2BdFfac6CE2BFdB6640F4F80f226bc10bAB", decimals: 18 },
      "BTC.B": { address: "0x152b9d0FdC40C096757F570A51E494bd4b943E50", decimals: 8 },
      "DAI.E": { address: "0xd586E7F844cEa2F87f50152665BCbc2C279D8d70", decimals: 18 },
      JOE: { address: "0x6e84a6216eA6dACC71eE8E6b0a5B7322EEbC0fDd", decimals: 18 },
    },
    display: { "WETH.E": "WETH.e", "BTC.B": "BTC.b", "DAI.E": "DAI.e", USDT: "USDt" },
    usdStables: ["USDC", "USDT", "DAI.E"],
    examples: "AVAX, USDC, USDT, WAVAX, BTC.b, WETH.e, JOE…",
    exampleToken: { symbol: "JOE", address: "0x6e84a6216eA6dACC71eE8E6b0a5B7322EEbC0fDd" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  {
    id: 59144,
    key: "linea",
    prefix: "linea",
    name: "Linea",
    viem: linea,
    rpcEnv: "LINEA_RPC_URL",
    rpcFallback: "https://linea-rpc.publicnode.com",
    goplusId: "59144",
    lcx: false,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f", decimals: 18 },
      USDC: { address: "0x176211869cA2b568f2A7D4EE941E073a821EE1ff", decimals: 6 },
      USDT: { address: "0xA219439258ca9da29E9Cc4cE5596924745e12B93", decimals: 6 },
      WBTC: { address: "0x3aAB2285ddcDdaD8edf438C1bAB47e1a9D05a9b4", decimals: 8 },
      DAI: { address: "0x4AF15ec2A0BD43Db75dd04E62FAA3B8EF36b00d5", decimals: 18 },
    },
    usdStables: ["USDC", "USDT", "DAI"],
    examples: "ETH, USDC, USDT, WETH, WBTC, DAI…",
    exampleToken: { symbol: "WBTC", address: "0x3aAB2285ddcDdaD8edf438C1bAB47e1a9D05a9b4" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  {
    id: 130,
    key: "unichain",
    prefix: "unichain",
    name: "Unichain",
    viem: unichain,
    rpcEnv: "UNICHAIN_RPC_URL",
    rpcFallback: "https://unichain-rpc.publicnode.com",
    goplusId: "130",
    lcx: false,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
      USDC: { address: "0x078D782b760474a361dDA0AF3839290b0EF57AD6", decimals: 6 },
      USDT0: { address: "0x9151434b16b9763660705744891fA906F660EcC5", decimals: 6 },
      UNI: { address: "0x8f187aA05619a017077f5308904739877ce9eA21", decimals: 18 },
    },
    display: { USDT0: "USD₮0" },
    usdStables: ["USDC", "USDT0"],
    examples: "ETH, USDC, USDT0, WETH, UNI…",
    exampleToken: { symbol: "UNI", address: "0x8f187aA05619a017077f5308904739877ce9eA21" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  {
    id: 146,
    key: "sonic",
    prefix: "sonic",
    name: "Sonic",
    viem: sonic,
    rpcEnv: "SONIC_RPC_URL",
    rpcFallback: "https://sonic-rpc.publicnode.com",
    goplusId: "146",
    lcx: false,
    majors: {
      S: { address: NATIVE, decimals: 18 },
      WS: { address: "0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38", decimals: 18 },
      USDC: { address: "0x29219dd400f2Bf60E5a23d13Be72B486D4038894", decimals: 6 },
      USDT: { address: "0x6047828dc181963ba44974801FF68e538dA5eaF9", decimals: 6 },
      WETH: { address: "0x50c42dEAcD8Fc9773493ED674b675bE577f2634b", decimals: 18 },
    },
    display: { WS: "wS" },
    usdStables: ["USDC", "USDT"],
    examples: "S, USDC, USDT, wS, WETH…",
    // GoPlus has no honeypot simulation for Sonic WETH (proxy): the example would answer UNKNOWN.
    exampleToken: { symbol: "USDC", address: "0x29219dd400f2Bf60E5a23d13Be72B486D4038894" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  // Batch 3 (2026-12-22): same on-chain checks (AllowanceHolder code, GoPlus, every major's
  // symbol/decimals). Berachain HONEY left out: the address we had read back as "BUSD".
  // Gnosis left out: AllowanceHolder has code there, but the 0x Swap API refused every pair
  // ("The input is invalid") in paid production calls.
  {
    id: 534352,
    key: "scroll",
    prefix: "scroll",
    name: "Scroll",
    viem: scroll,
    rpcEnv: "SCROLL_RPC_URL",
    rpcFallback: "https://scroll-rpc.publicnode.com",
    goplusId: "534352",
    lcx: false,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0x5300000000000000000000000000000000000004", decimals: 18 },
      USDC: { address: "0x06eFdBFf2a14a7c8E15944D1F4A48F9F95F663A4", decimals: 6 },
      USDT: { address: "0xf55BEC9cafDbE8730f096Aa55dad6D22d44099Df", decimals: 6 },
      WBTC: { address: "0x3C1BCa5a656e69edCD0D4E36BEbb3FcDAcA60Cf1", decimals: 8 },
      DAI: { address: "0xcA77eB3fEFe3725Dc33bccB54eDEFc3D9f764f97", decimals: 18 },
      SCR: { address: "0xd29687c813D741E2F938F4aC377128810E217b1b", decimals: 18 },
    },
    usdStables: ["USDC", "USDT", "DAI"],
    examples: "ETH, USDC, USDT, WETH, WBTC, SCR…",
    // GoPlus has no honeypot simulation for SCR: the example would answer UNKNOWN.
    exampleToken: { symbol: "USDC", address: "0x06eFdBFf2a14a7c8E15944D1F4A48F9F95F663A4" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  {
    id: 80094,
    key: "berachain",
    prefix: "bera",
    name: "Berachain",
    viem: berachain,
    rpcEnv: "BERACHAIN_RPC_URL",
    rpcFallback: "https://berachain-rpc.publicnode.com",
    goplusId: "80094",
    lcx: false,
    majors: {
      BERA: { address: NATIVE, decimals: 18 },
      WBERA: { address: "0x6969696969696969696969696969696969696969", decimals: 18 },
      "USDC.E": { address: "0x549943e04f40284185054145c6E4e9568C1D3241", decimals: 6 },
      USDT0: { address: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736", decimals: 6 },
      WETH: { address: "0x2F6F07CDcf3588944Bf4C42aC74ff24bF56e7590", decimals: 18 },
      WBTC: { address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c", decimals: 8 },
    },
    display: { "USDC.E": "USDC.e", USDT0: "USD₮0" },
    usdStables: ["USDC.E", "USDT0"],
    examples: "BERA, USDC.e, USDT0, WBERA, WETH, WBTC…",
    exampleToken: { symbol: "WBTC", address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  {
    id: 480,
    key: "worldchain",
    prefix: "world",
    name: "World Chain",
    viem: worldchain,
    rpcEnv: "WORLDCHAIN_RPC_URL",
    rpcFallback: "https://worldchain-mainnet.g.alchemy.com/public",
    goplusId: "480",
    lcx: false,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
      USDC: { address: "0x79A02482A880bCE3F13e09Da970dC34db4CD24d1", decimals: 6 },
      WLD: { address: "0x2cFc85d8E48F8EAB294be644d9E25C3030863003", decimals: 18 },
      WBTC: { address: "0x03C7054BCB39f7b2e5B2c7AcB37583e32D70Cfa3", decimals: 8 },
    },
    usdStables: ["USDC"],
    examples: "ETH, USDC, WETH, WLD, WBTC…",
    exampleToken: { symbol: "WLD", address: "0x2cFc85d8E48F8EAB294be644d9E25C3030863003" },
    // Paid production GO 10/10 via 0x, 2026-12-22.
    listed: true,
  },
  {
    // Robinhood Chain (Arbitrum Orbit L2). Checked 2026-12-24 via the public RPC: WETH 18 and
    // USDG 6 / USDe 18 decimals read on-chain; 0x AllowanceHolder has code; LCX's router has none;
    // GoPlus token_security answers for 4663. USDG here is Paxos's canonical 0x5fc5…d168 only:
    // a look-alike "Paxos USDG" sits at 0x0A3B…954F. Stock Tokens are NOT routed (US-person gate).
    id: 4663,
    key: "robinhood",
    prefix: "rh",
    name: "Robinhood Chain",
    viem: robinhood,
    rpcEnv: "ROBINHOOD_RPC_URL",
    rpcFallback: "https://rpc.mainnet.chain.robinhood.com",
    goplusId: "4663",
    lcx: false,
    majors: {
      ETH: { address: NATIVE, decimals: 18 },
      WETH: { address: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", decimals: 18 },
      USDG: { address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", decimals: 6 },
      USDE: { address: "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34", decimals: 18 },
    },
    display: { USDE: "USDe" },
    usdStables: ["USDG"],
    examples: "ETH, WETH, USDG, USDe…",
    exampleToken: { symbol: "USDe", address: "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34" },
    // Hidden until one paid production call returns GO with every guard passing.
    listed: false,
  },
];

export const evmChain = (key: string) => EVM_CHAINS.find((c) => c.key === key);
