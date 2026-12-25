import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { viewOwner } from "@/lib/pre-trade-bundle";
import { bankrCapLine, pipsPct, launchTaxGate, type LaunchpadOrigin } from "@/lib/launchpad-origin";

// 2026-12-26: every Bankr Hook launch came back CAUTION "ownership not renounced".
// GoPlus names the factory owner (0xa73215…6530) as owner_address, but the verified
// BankrLaunchToken has no owner(), mint, tax, pause or blocklist (PHIL 0x109a…9ba3).
const FACTORY_OWNER = "0xa73215E8226258e1A367C85A728AD346172d6530";

function owner(powers: { flag: string; severity: string }[] = []) {
  return {
    address: "0x109ab8ad1feb0d2cd169ef9ebf6df0a53da39ba3",
    ownerAddress: FACTORY_OWNER,
    ownershipRenounced: false,
    renounceIsReal: false,
    isOpenSource: true,
    powerCount: powers.length,
    severity: { critical: 0, high: 0, medium: powers.length },
    powers: powers.map((p) => ({ ...p, attack: "" })),
    verdict: "limited_controls",
    recommendation: "",
  } as never;
}

const bankr: LaunchpadOrigin = {
  launchpad: "Bankr Hook",
  factory: "0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E",
  hook: "0xf8Df392d399aF9c1235B02e5df8c56fEdb7978Cc",
  poolId: null,
  buyTaxPct: 1.75,
  sellTaxPct: 1.75,
  taxSource: "BankrHookLens currentFeePips() on chain",
  metadataEditable: null,
  basis: "BankrLaunchFactory records this token",
  context: null,
  ownerlessByDesign: true,
  source: "",
};

describe("Bankr Hook launches", () => {
  it("treats the factory-owner owner_address as no owner when the chain has no owner()", () => {
    expect(viewOwner(owner(), false, true, null, true, bankr).status).toBe("clean");
  });

  it("keeps the risk when the chain shows an owner function or a real power is flagged", () => {
    expect(viewOwner(owner(), false, false, null, true, bankr).status).toBe("risk");
    expect(viewOwner(owner([{ flag: "is_mintable", severity: "medium" }]), false, true, null, true, bankr).status).toBe("risk");
    expect(viewOwner(owner(), false, true, null, true, { ...bankr, ownerlessByDesign: false }).status).toBe("risk");
  });

  it("reads the 1.75% hook fee as an ordinary pool tax", () => {
    expect(pipsPct(17500)).toBe(1.75);
    expect(pipsPct(2_000_000)).toBeNull();
    expect(launchTaxGate(bankr).status).toBe("ok");
  });

  it("states the launch-day 2% wallet cap only while it applies", () => {
    expect(bankrCapLine(10_000n + 7200n, false, 10_000)).toMatch(/2% of supply for about 2 more hours/);
    expect(bankrCapLine(9_000n, false, 10_000)).toBeNull();
    expect(bankrCapLine(20_000n, true, 10_000)).toBeNull();
  });
});
