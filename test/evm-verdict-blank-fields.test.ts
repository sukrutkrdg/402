import { describe, it, expect, vi } from "vitest";

const sec = vi.hoisted(() => ({ v: {} as Record<string, unknown> }));
vi.mock("@/lib/arbitrum/token-security", () => ({ evmTokenSecurity: async () => sec.v, untestedSecurity: () => null, arbTokenSecurity: async () => sec.v }));
vi.mock("@/lib/bankr-launch", () => ({ bankrLaunch: async () => null, top10Excluding: () => null }));

import { arbTokenVerdict } from "@/lib/arb-services";

const clean = {
  tokenName: "T", tokenSymbol: "T", isHoneypot: false, cannotSellAll: false, buyTaxPct: 0, sellTaxPct: 0, isMintable: false,
  ownerRenounced: true, canTakeBackOwnership: false, hiddenOwner: false, transferPausable: false, isBlacklisted: false,
  slippageModifiable: false, personalSlippageModifiable: false, antiWhaleModifiable: false, ownerChangeBalance: false,
  selfdestruct: false, isProxy: false, isOpenSource: true, holderCount: 1000, lpLockedPct: null, top10Pct: null, topHolders: [],
};
const verdict = async (o = {}) => {
  sec.v = { ...clean, ...o };
  return (await arbTokenVerdict({ address: "0x" + "11".repeat(20) })) as { verdict: string; reasons: string[] };
};

describe("EVM token verdict with blank GoPlus fields", () => {
  it("is SAFE only when the sell side was actually read", async () => {
    expect((await verdict()).verdict).toBe("SAFE");
    const tax = await verdict({ sellTaxPct: null });
    expect(tax.verdict).toBe("CAUTION");
    expect(tax.reasons.join()).toMatch(/unknown, not zero/);
    expect((await verdict({ isHoneypot: null })).verdict).toBe("CAUTION");
  });
});
