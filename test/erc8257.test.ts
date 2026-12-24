import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { jcs, manifestHash, toolManifest, ERC8257_TOOLS, ERC8257_TYPE } from "@/lib/erc8257";

const CREATOR = "0x973a31858f4d2125f48c880542da11a2796f12d6";

describe("ERC-8257 manifests", () => {
  it("JCS sorts keys and drops nothing else (RFC 8785 examples)", () => {
    expect(jcs({ b: 2, a: [1, "x", true, null], c: { z: 1, y: "é" } })).toBe('{"a":[1,"x",true,null],"b":2,"c":{"y":"é","z":1}}');
  });
  it("builds a valid manifest for every hero tool", () => {
    for (const slug of Object.keys(ERC8257_TOOLS)) {
      const m = toolManifest(slug, "https://402.com.tr", CREATOR)!;
      expect(m, slug).toBeTruthy();
      expect(m.type).toBe(ERC8257_TYPE);
      expect([...(m.name as string)].length).toBeLessThanOrEqual(128);
      expect([...(m.description as string)].length).toBeLessThanOrEqual(500);
      expect(m.endpoint).toBe(`https://402.com.tr/api/x402/${slug}`);
      expect(m.creatorAddress).toMatch(/^0x[0-9a-f]{40}$/);
      for (const t of m.tags as string[]) expect(["ai", "defi", "nft", "trading", "image", "security"]).toContain(t);
      const p = (m.pricing as { amount: string; protocol: string }[])[0];
      expect(Number(p.amount)).toBeGreaterThan(0);
      expect(p.protocol).toBe("x402");
    }
  });
  it("prices token-verdict at its catalog price in USDC base units", () => {
    const m = toolManifest("token-verdict", "https://402.com.tr", CREATOR)!;
    expect((m.pricing as { amount: string }[])[0].amount).toBe("30000");
  });
  it("is deterministic (the onchain hash must keep matching)", () => {
    const a = toolManifest("safe-swap", "https://402.com.tr", CREATOR);
    const b = toolManifest("safe-swap", "https://402.com.tr", CREATOR.toUpperCase().replace("0X", "0x"));
    expect(manifestHash(a)).toBe(manifestHash(b));
    expect(manifestHash(a)).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it("refuses unlisted tools and a bad creator", () => {
    expect(toolManifest("web-search", "https://402.com.tr", CREATOR)).toBeNull();
    expect(toolManifest("token-verdict", "https://402.com.tr", "nope")).toBeNull();
  });
});
