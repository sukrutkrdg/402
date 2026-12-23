import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { campaignsFor, summarise, endingSoonNote, type MerklOpportunity } from "@/lib/merkl";
import { venues, aaveCollateralUsd, readLines, dexName } from "@/lib/stock-liquidity-map";

const NOW = Date.parse("2026-12-23T18:00:00Z");
const day = 86_400;
const NVDA = "0x1111111111111111111111111111111111111111";
const rows: MerklOpportunity[] = [
  { type: "AAVE_V4_SPOKE_SUPPLY", identifier: "0xaa", name: "Supply NVDAc to the Aave V4 Coinbase Stocks Spoke", tvl: 7_183_412, apr: 2, dailyRewards: 400, latestCampaignEnd: String(NOW / 1000 + 8 * day), tokens: [{ address: NVDA, symbol: "NVDAc" }], protocol: { name: "Aave" } },
  { type: "AAVE_V4_HUB_SUPPLY", identifier: "0xbb", name: "Supply NVDAc to the Aave V4 Coinbase Stocks Hub", tvl: 7_183_461, apr: 2, dailyRewards: 400, latestCampaignEnd: String(NOW / 1000 + 8 * day), tokens: [{ address: NVDA }], protocol: { name: "Aave" } },
  { type: "ERC20LOGPROCESSOR", identifier: "0xcc", name: "LP in Pendle NVDAc", tvl: 770_725, apr: 11.3, dailyRewards: 240, latestCampaignEnd: String(NOW / 1000 + 2 * day), tokens: [{ address: NVDA }], protocol: { name: "Pendle" } },
  { type: "MORPHOSUPPLY", identifier: "0xdd", name: "Supply USDC", tvl: 1e6, tokens: [{ address: "0x2222222222222222222222222222222222222222" }] },
];

describe("merkl incentives", () => {
  it("finds the campaigns that touch an address, largest first, with days left", () => {
    const c = campaignsFor(rows, NVDA, NOW);
    expect(c.map((x) => x.identifier)).toEqual(["0xbb", "0xaa", "0xcc"]);
    expect(c[2].daysLeft).toBe(2);
  });
  it("summarises and flags campaigns ending within 7 days", () => {
    const c = campaignsFor(rows, NVDA, NOW);
    const s = summarise(c);
    expect(s.liveCampaigns).toBe(3);
    expect(s.endingWithin7d).toBe(1);
    expect(s.soonestEndDays).toBe(2);
    expect(endingSoonNote(c)).toMatch(/\$770,725 .* end within 2 days/);
    expect(endingSoonNote(campaignsFor(rows, "0x3333333333333333333333333333333333333333", NOW))).toBeNull();
  });
});

describe("stock liquidity map", () => {
  const pairs = [
    { dexId: "aero", pairAddress: "0xp1", baseToken: { address: NVDA }, liquidity: { usd: 4_800_000 } },
    { dexId: "aerodrome", pairAddress: "0xp2", baseToken: { address: NVDA }, liquidity: { usd: 260_000 } },
    { dexId: "uniswap", pairAddress: "0xp3", quoteToken: { address: NVDA }, liquidity: { usd: 900_000 } },
  ];
  it("groups Aerodrome's two DexScreener ids as one venue", () => {
    expect(dexName("aero")).toBe("aerodrome");
    expect(dexName("aerodrome-slipstream")).toBe("aerodrome");
    const v = venues(pairs, NVDA);
    expect(v[0]).toMatchObject({ dex: "aerodrome", liquidityUsd: 5_060_000, pools: 2 });
    expect(v[0].sharePct).toBeCloseTo(84.9, 1);
  });
  it("takes the Aave collateral from the spoke supply campaign, never spoke + hub", () => {
    expect(aaveCollateralUsd(rows, NVDA)).toBe(7_183_412);
    expect(aaveCollateralUsd(rows, "0x3333333333333333333333333333333333333333")).toBeNull();
  });
  it("calls out collateral larger than half the DEX depth", () => {
    const lines = readLines({ sym: "NVDAc", totalLiquidityUsd: 5_960_000, aerodromeSharePct: 84.9, deepest: { dex: "aerodrome", liquidityUsd: 4_800_000 }, aaveCollateralUsd: 7_183_412, overhangPct: 120.5, session: "closed", incentives: { liveCampaigns: 3, soonestEndDays: 2 } });
    expect(lines[1]).toMatch(/120.5% of its DEX depth.*reopen gap/);
  });
});
