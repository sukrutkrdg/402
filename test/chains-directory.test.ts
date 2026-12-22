import { describe, expect, it } from "vitest";
import { chainsDirectory } from "@/lib/chains-directory";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { SERVICES } from "@/lib/services";
import { GET } from "@/app/api/chains/route";

const dir = chainsDirectory("https://402.com.tr");

describe("/api/chains", () => {
  it("lists Base, Arbitrum, every listed table chain and Solana", () => {
    const keys = dir.chains.map((c) => c.key);
    expect(keys.slice(0, 2)).toEqual(["base", "arbitrum"]);
    for (const d of EVM_CHAINS.filter((c) => c.listed)) expect(keys).toContain(d.key);
    for (const d of EVM_CHAINS.filter((c) => !c.listed)) expect(keys).not.toContain(d.key);
    expect(keys.at(-1)).toBe("solana");
    expect(dir.count).toBe(dir.chains.length);
  });

  it("names only visible services, at their catalog price", () => {
    const visible = new Map(SERVICES.filter((s) => !s.hidden).map((s) => [s.id, s.price]));
    for (const c of dir.chains) {
      expect(visible.get(c.safeSwap.service), c.safeSwap.service).toBe(c.safeSwap.price);
      expect(visible.get(c.tokenVerdict.service), c.tokenVerdict.service).toBe(c.tokenVerdict.price);
    }
  });

  it("offers LCX only where the table says its contracts exist", () => {
    for (const c of dir.chains.filter((x) => x.chainId !== "solana")) {
      const def = EVM_CHAINS.find((d) => d.key === c.key);
      const lcx = def ? def.lcx : true; // Base and Arbitrum route through LCX
      expect(c.safeSwap.routes.includes("LCX Liberty DEX"), c.key).toBe(lcx);
      expect(c.safeSwap.swapTargets.length, c.key).toBe(lcx ? 3 : 1);
    }
  });

  it("shows display symbols and marks USD stables", () => {
    const bera = dir.chains.find((c) => c.key === "berachain")!;
    expect(bera.tokens.find((t) => t.symbol === "USDC.e")?.usdStable).toBe(true);
    const bsc = dir.chains.find((c) => c.key === "bsc")!;
    expect(bsc.tokens.find((t) => t.symbol === "USDC")?.decimals).toBe(18);
    const sol = dir.chains.find((c) => c.key === "solana")!;
    expect(sol.tokenVerdict.param).toBe("mint");
  });

  it("is open to any origin and cacheable", async () => {
    const res = await GET();
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toContain("max-age");
  });
});
