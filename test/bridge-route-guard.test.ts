import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { guardBridgeTransaction, lifiDiamondOn, LIFI_DIAMOND } from "@/lib/bridge-route";

// Audit 2026-12-23: bridge-route handed out LiFi's transaction unchecked.
const ME = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const good = {
  action: { fromToken: { address: USDC }, fromAmount: "50000000", fromAddress: ME, toAddress: ME },
  estimate: { approvalAddress: LIFI_DIAMOND },
  transactionRequest: { to: LIFI_DIAMOND, from: ME, chainId: 8453, value: "0x0", data: `0xabcdef${"0".repeat(24)}${ME.slice(2)}` },
};
const want = { fromChain: 8453, fromAmount: "50000000", sender: ME };
const failed = (q: typeof good) => guardBridgeTransaction(q, want).filter((c) => !c.ok).map((c) => c.rule);

describe("guardBridgeTransaction", () => {
  it("passes a LiFi Diamond tx that delivers to the sender", () => {
    expect(failed(good)).toEqual([]);
  });
  it("refuses an unknown target", () => {
    expect(failed({ ...good, transactionRequest: { ...good.transactionRequest, to: "0x000000000000000000000000000000000000dead" } })).toContain("known bridge contract (LiFi Diamond)");
  });
  it("refuses another receiver", () => {
    const other = "0x1111111111111111111111111111111111111111";
    expect(failed({ ...good, action: { ...good.action, toAddress: other } })).toContain("delivers to your own address");
  });
  it("refuses a different amount, ETH sent with a token bridge, or another spender", () => {
    expect(failed({ ...good, action: { ...good.action, fromAmount: "60000000" } })).toContain("sends exactly the amount asked");
    expect(failed({ ...good, transactionRequest: { ...good.transactionRequest, value: "1000" } })).toContain("no native coin sent with a token bridge");
    expect(failed({ ...good, estimate: { approvalAddress: "0x2222222222222222222222222222222222222222" } })).toContain("approval only for the bridge contract");
  });
  it("uses each chain's own Diamond (li.quest/v1/chains)", () => {
    expect(lifiDiamondOn(8453)).toBe(LIFI_DIAMOND);
    expect(lifiDiamondOn(59144)).toBe("0xde1e598b81620773454588b85d6b5d4eec32573e");
    expect(lifiDiamondOn(130)).toBe("0x864b314d4c5a0399368609581d3e8933a63b9232");
    expect(lifiDiamondOn(80094)).toBe("0xf909c4ae16622898b885b89d7f839e0244851c66");
  });
});
