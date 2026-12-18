import { describe, it, expect } from "vitest";
import { viewOwner } from "@/lib/pre-trade-bundle";
import { knownIssuer } from "@/lib/known-issuers";
import { sellSwitchCheck } from "@/lib/safe-swap";

// 2026-12-18, owner-approved: GoPlus reads owner_change_balance + hidden_owner on
// the canonical Base AAVE and VIRTUAL, so token-verdict said AVOID and safe-swap
// refused the real tokens. Measured on the live API before this change.
const AAVE = "0x63706e401c06ac8513145b7687a14804d17f814b";
const COPY = "0x1111111111111111111111111111111111111111";

type P = { flag: string; severity: "critical" | "high" | "medium"; attack: string };
const pw = (flag: string, severity: P["severity"]): P => ({ flag, severity, attack: "" });
function out(powers: P[], powerCount = powers.length) {
  return {
    address: AAVE,
    ownerAddress: null,
    ownershipRenounced: false,
    renounceIsReal: false,
    isOpenSource: true,
    powerCount,
    severity: {
      critical: powers.filter((p) => p.severity === "critical").length,
      high: powers.filter((p) => p.severity === "high").length,
      medium: powers.filter((p) => p.severity === "medium").length,
    },
    powers,
    verdict: "owner_controlled_danger",
    recommendation: "",
  } as never;
}
const aavePowers = [pw("owner_change_balance", "critical"), pw("hidden_owner", "critical"), pw("is_mintable", "medium")];

describe("known issuer owner powers", () => {
  it("the canonical AAVE with its own powers and a clean gate is clean, and safe-swap passes it", () => {
    const v = viewOwner(out(aavePowers), false, false, knownIssuer(AAVE), true);
    expect(v.status).toBe("clean");
    expect(v.reason).toMatch(/known issuer.*owner_change_balance/);
    expect(sellSwitchCheck(v as never).ok).toBe(true);
  });

  it("matches the address in any case", () => {
    expect(knownIssuer(AAVE.toUpperCase().replace("0X", "0x"))?.symbol).toBe("AAVE");
  });

  it("a copycat at another address keeps the STOP", () => {
    const v = viewOwner(out(aavePowers), false, false, knownIssuer(COPY), true);
    expect(v.status).toBe("stop");
  });

  it("stays STOP when the gate was not clean", () => {
    expect(viewOwner(out(aavePowers), false, false, knownIssuer(AAVE), false).status).toBe("stop");
  });

  it("stays STOP when a power not listed for the issuer appears", () => {
    const v = viewOwner(out([...aavePowers, pw("transfer_pausable", "high")]), false, false, knownIssuer(AAVE), true);
    expect(v.status).toBe("stop");
    expect(sellSwitchCheck(v as never).ok).toBe(false);
  });

  it("stays STOP when the power list was cut short", () => {
    expect(viewOwner(out(aavePowers, 9), false, false, knownIssuer(AAVE), true).status).toBe("stop");
  });

  it("without an issuer the reading is unchanged", () => {
    expect(viewOwner(out(aavePowers)).status).toBe("stop");
  });
});

describe("known issuer token-risk context", () => {
  it("moves a listed hidden_owner to context for the exact address only", async () => {
    const { issuerContextRiskFlags } = await import("@/lib/known-issuers");
    expect(issuerContextRiskFlags("0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b", ["hidden_owner", "mintable"])).toEqual(["hidden_owner"]);
    expect(issuerContextRiskFlags(COPY, ["hidden_owner", "mintable"])).toEqual([]);
  });

  it("never moves a flag that is not listed, nor one that is absent", async () => {
    const { issuerContextRiskFlags } = await import("@/lib/known-issuers");
    expect(issuerContextRiskFlags(AAVE, ["transfer_pausable", "has_blacklist", "honeypot"])).toEqual([]);
  });
});
