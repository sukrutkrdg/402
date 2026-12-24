import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { transferredOf, SOL_STABLES } from "@/lib/sol-stablecoin-accept-check";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const bal = (owner: string, ui: string, mint = USDC) => ({ mint, owner, uiTokenAmount: { uiAmountString: ui } });

describe("Solana stablecoin accept check", () => {
  it("measures what left the payer and what reached the receiver, for this mint only", () => {
    const pre = [bal("PAYER", "100"), bal("ME", "5"), bal("PAYER", "50", "OTHER")];
    const post = [bal("PAYER", "75"), bal("ME", "30"), bal("PAYER", "0", "OTHER")];
    expect(transferredOf(pre, post, USDC, "PAYER", "ME")).toEqual({ sent: 25, received: 25 });
    expect(transferredOf(pre, post, USDC, "PAYER", null)).toEqual({ sent: 25, received: null });
  });
  it("a new receiving account (no pre balance) still counts", () => {
    expect(transferredOf([bal("PAYER", "10")], [bal("PAYER", "0"), bal("ME", "10")], USDC, "PAYER", "ME")).toEqual({ sent: 10, received: 10 });
  });
  it("flags the issuers that can move funds out of any account", () => {
    expect(SOL_STABLES.filter((s) => s.permanentDelegate).map((s) => s.symbol)).toEqual(["PYUSD", "USDG"]);
  });
});
