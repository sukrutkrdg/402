import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { applyBankrLaunch } from "@/lib/arb-services";
import { top10Excluding } from "@/lib/bankr-launch";

// JA 0x99be…9ba3 on Robinhood Chain, GoPlus holders 2026-12-26: 85% PoolManager, 15% vesting escrow.
const PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const ESCROW = "0xe4791bb38478a4ffafc8a20647a8adb527edef5f";
const launch = {
  factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427" as const,
  infra: [
    { address: PM, role: "pool liquidity (Uniswap v4 PoolManager)" as const },
    { address: ESCROW, role: "creator vesting escrow" as const },
  ],
  feePct: 1.75,
};

describe("Bankr Hook launches on Robinhood Chain", () => {
  it("takes the pool and the vesting escrow out of the top-10 figure", () => {
    const holders = [
      { address: PM, percent: 85 },
      { address: ESCROW, percent: 15 },
      { address: "0x000000000000000000000000000000000000dead", percent: 0 },
    ];
    expect(top10Excluding(holders, [PM, ESCROW])).toBe(0);
  });

  it("drops the false concentration caution and states the launch terms", () => {
    const caution = ["Top-10 holders own 100% — concentrated"];
    const positives: string[] = [];
    const s = { topHolders: [{ address: PM, percent: 85, isContract: true }, { address: ESCROW, percent: 15, isContract: true }] } as never;
    const out = applyBankrLaunch(launch, s, caution, positives);
    expect(caution).toEqual([]);
    expect(positives[0]).toMatch(/Bankr Hook launch .* 85% pool liquidity .* 15% creator vesting escrow; 1\.75% fee/);
    expect(out.top10ExcludingInfraPct).toBe(0);
  });

  it("still flags real concentration outside the launch contracts", () => {
    const caution = ["Top-10 holders own 100% — concentrated"];
    const s = { topHolders: [{ address: PM, percent: 30, isContract: true }, { address: "0xabc0000000000000000000000000000000000001", percent: 60, isContract: false }] } as never;
    applyBankrLaunch(launch, s, caution, []);
    expect(caution[0]).toMatch(/outside the pool and vesting escrow own 60%/);
  });
});
