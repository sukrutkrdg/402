import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("server-only", () => ({}));

import { viewOwner } from "@/lib/pre-trade-bundle";
import { taxPct, launchTaxLine, LAUNCHPAD_SUITES, type LaunchpadOrigin } from "@/lib/launchpad-origin";

// 2026-12-23: fresh Clanker v5 and o1 Tax launches have no GoPlus owner_address,
// and "no owner on chain" was only accepted for established tokens, so every one
// came back UNKNOWN (refunded, useless to a launchpad). Measured locally on BSF,
// AURUM (Clanker v5) and PAM (o1 Tax v2) before this change.
const TOKEN = "0x25427AFeC44d778a477eE23bd3b861542d46ccCc";

function owner(verdict: string, ownerAddress: string | null = null, isOpenSource: boolean | null = true) {
  return {
    address: TOKEN,
    ownerAddress,
    ownershipRenounced: false,
    renounceIsReal: false,
    isOpenSource,
    powerCount: 0,
    severity: { critical: 0, high: 0, medium: 0 },
    powers: [],
    verdict,
    recommendation: "",
  } as never;
}

const clankerV5: LaunchpadOrigin = {
  launchpad: "Clanker v5",
  factory: "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0",
  hook: "0x5E320eA6278107968C119942E57d876c5F922AcC",
  poolId: null,
  buyTaxPct: 2,
  sellTaxPct: 2,
  metadataEditable: true,
  basis: "Clanker v5 factory answers isLaunchToken(token) = true",
  source: "",
};

describe("launchpad-origin owner view", () => {
  it("a launchpad token with no owner on chain is owner-clean", () => {
    const v = viewOwner(owner("unknown"), false, true, null, true, clankerV5);
    expect(v.status).toBe("clean");
    expect(v.reason).toContain("Clanker v5");
  });

  it("the renounced_clean path with missing GoPlus fields is also settled by the launchpad", () => {
    expect(viewOwner(owner("renounced_clean", null, null), false, true, null, true, clankerV5).status).toBe("clean");
  });

  it("without the launchpad it stays unverified, as before", () => {
    expect(viewOwner(owner("unknown"), false, true, null, true, null).status).toBe("unverified");
  });

  it("a launchpad token that HAS an owner() on chain is not cleared", () => {
    expect(viewOwner(owner("unknown"), false, false, null, true, clankerV5).status).toBe("unverified");
  });

  it("GoPlus reporting an owner address is not overridden", () => {
    expect(viewOwner(owner("unknown", "0x1111111111111111111111111111111111111111"), false, true, null, true, clankerV5).status).toBe("unverified");
  });

  it("a critical owner power still stops, launchpad or not", () => {
    const o = { ...(owner("owner_controlled_danger") as object), powers: [{ flag: "owner_change_balance", severity: "critical", attack: "" }] } as never;
    expect(viewOwner(o, false, true, null, true, clankerV5).status).toBe("stop");
  });
});

describe("launchpad tax", () => {
  it("reads the hook's 1e24 scale (3e22 = 3%, as read on chain)", () => {
    expect(taxPct({ quoteRate: 3n * 10n ** 22n, burnRate: 0n })).toBe(3);
    expect(taxPct({ quoteRate: 2n * 10n ** 22n, burnRate: 5n * 10n ** 21n })).toBe(2.5);
  });

  it("a value outside 0-100% is reported as unread, not as a number", () => {
    expect(taxPct({ quoteRate: 10n ** 25n, burnRate: 0n })).toBeNull();
  });

  it("the report line names the launchpad, both rates and where the tax is taken", () => {
    const line = launchTaxLine(clankerV5);
    expect(line).toContain("Clanker v5");
    expect(line).toContain("2% buy / 2% sell");
    expect(line).toContain("hook");
  });

  it("only factories from the launchpads' published deployments are listed", () => {
    expect(LAUNCHPAD_SUITES.map((s) => s.factory)).toEqual([
      "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0",
      "0x53C59d8d335681d58F564cF62073fA3C57cF81ee",
      "0xfF6ff1DFa6938707Db8dD78D7E74999e8177126f",
      "0x29CAD997f3cf1aa9CA51E12BE29C09E3E00F119A",
    ]);
  });
});

describe("token-verdict UNKNOWN reasons", () => {
  const src = readFileSync("src/lib/token-verdict.ts", "utf8");
  it("UNKNOWN lists the checks that could not run instead of 'came back clean'", () => {
    expect(src).toContain("not verified:");
    expect(src).toMatch(/verdict === "UNKNOWN"\s*\?\s*notVerified/);
  });
});
