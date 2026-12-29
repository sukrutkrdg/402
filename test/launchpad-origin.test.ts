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
  taxSource: "pool hook effectiveFeeRates() on chain",
  context: null,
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

describe("Zora and BaseStonk recognition", () => {
  it("a launch log names the token in a topic or a data word, and nothing else does", async () => {
    const { logNamesToken } = await import("@/lib/launchpad-origin");
    const tok = "0x2a05f61d75b0ef417b25d321da86a420ae4a6222" as const;
    const word = ("0x" + tok.slice(2).padStart(64, "0")) as `0x${string}`;
    expect(logNamesToken({ topics: ["0x" + "ab".repeat(32) as `0x${string}`, word], data: "0x" }, tok)).toBe(true);
    expect(logNamesToken({ topics: [], data: ("0x" + "00".repeat(32) + word.slice(2)) as `0x${string}` }, tok)).toBe(true);
    expect(logNamesToken({ topics: [word.replace(/2$/, "3") as `0x${string}`], data: "0x" }, tok)).toBe(false);
  });

  it("BaseStonk launchers are the published Base list, current and retired", async () => {
    const { BASESTONK_LAUNCHERS, ZORA_FACTORY } = await import("@/lib/launchpad-origin");
    expect(BASESTONK_LAUNCHERS).toContain("0x4BC0E8c2caaB145612956652A5668864FfcC7AF7");
    expect(BASESTONK_LAUNCHERS).toContain("0x74655F443D25c5d401a582c68dEA02ACd170E12f");
    expect(BASESTONK_LAUNCHERS).toHaveLength(11);
    expect(ZORA_FACTORY).toBe("0x777777751622c0d3258f214F9DF38E35BF45baF3");
  });

  it("a Zora coin is reported with limited owner powers, not as ownerless", async () => {
    const { launchpadOwnerReason } = await import("@/lib/pre-trade-bundle");
    const zora = { ...clankerV5, launchpad: "Zora", context: "Zora coin owners can change the payout recipient" };
    expect(launchpadOwnerReason(zora)).toMatch(/^owner powers limited by design/);
    expect(launchpadOwnerReason(clankerV5)).toMatch(/^no owner/);
    expect(viewOwner(owner("unknown"), false, true, null, true, zora).status).toBe("clean");
  });
});

// Audit 2026-12-23: a hook tax was always listed as a positive, so a 60% sell
// tax launch could come back SAFE. It now gates like a token tax.
describe("launchTaxGate", () => {
  it("gates the hook tax at the pre-trade-gate thresholds", async () => {
    const { launchTaxGate } = await import("@/lib/launchpad-origin");
    const at = (buy: number | null, sell: number | null) =>
      launchTaxGate({ ...clankerV5, buyTaxPct: buy, sellTaxPct: sell }).status;
    expect(at(2, 2)).toBe("ok");
    expect(at(3, 19.99)).toBe("ok");
    expect(at(3, 20)).toBe("risk");
    expect(at(25, 3)).toBe("risk");
    expect(at(3, 60)).toBe("stop");
    expect(at(null, null)).toBe("unread");
    // One readable side is enough to refuse, never enough to clear.
    expect(at(60, null)).toBe("stop");
    expect(at(null, 25)).toBe("risk");
    expect(at(3, null)).toBe("unread");
  });

  it("counts the anti-sniper surcharge in the tax", () => {
    const pct = taxPct({ quoteRate: 3n * 10n ** 22n, burnRate: 0n, surchargeRate: 5n * 10n ** 23n });
    expect(pct).toBe(53);
    // 3% + 99% is a real reading (all of it), not a wrong scale.
    expect(taxPct({ quoteRate: 3n * 10n ** 22n, burnRate: 0n, surchargeRate: 99n * 10n ** 22n })).toBe(100);
  });

  it("the bundle gates on it and no longer lists the tax as a positive unconditionally", () => {
    const src = readFileSync("src/lib/pre-trade-bundle.ts", "utf8");
    expect(src).toContain('launchTax?.status === "stop" ? [taxView("stop")]');
    expect(src).not.toContain("positives.push(launchTaxLine(launchpad))");
    expect(src).toMatch(/launchTax\?\.status === "unread"\) unverified\.push\(\{ check: "launchpad-tax".*gating: true/);
  });
});
