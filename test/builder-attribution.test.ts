import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ appBuilderCode: "bc_pa0gqlv1" }) }));
import { Attribution } from "ox/erc8021";
import { builderSuffix, withBuilderCode, stripBuilderCode } from "@/lib/builder-attribution";

/**
 * Swaps we hand out carry our ERC-8021 Builder Code so Base credits them to this
 * app; the guards must still decode exactly what the router built.
 */
describe("builder attribution on swap calldata", () => {
  it("encodes schema 0 exactly like the reference implementation (ox)", () => {
    expect("0x" + builderSuffix("bc_pa0gqlv1")).toBe(Attribution.toDataSuffix({ codes: ["bc_pa0gqlv1"] }));
  });

  it("appends once and strips back to the router's calldata", () => {
    const raw = "0xabcdef0123";
    const tagged = withBuilderCode(raw);
    expect(tagged).toBe(raw + builderSuffix("bc_pa0gqlv1"));
    expect(withBuilderCode(tagged)).toBe(tagged);
    expect(stripBuilderCode(tagged)).toBe(raw);
    expect(stripBuilderCode(raw)).toBe(raw);
  });

  it("leaves empty or malformed data alone", () => {
    expect(withBuilderCode("0x")).toBe("0x");
    expect(withBuilderCode("not hex")).toBe("not hex");
  });

  it("the swap builder appends it and the guard strips it before decoding", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/lib/base-swap.ts", "utf8")).toMatch(/data: withBuilderCode\(q\.transaction\.data\)/);
    const guard = readFileSync("src/lib/safe-swap.ts", "utf8");
    expect(guard).toMatch(/ALLOWANCE_HOLDER_ABI, data: stripBuilderCode\(q\.transaction\.data\)/);
    expect(guard).toMatch(/lcxCalldataProblem\(stripBuilderCode\(q\.transaction\.data\)/);
  });
});

import { OUR_DATA_SUFFIX, erc8021Suffix } from "@/lib/builder-suffix";

describe("client-side Builder Code suffix (approvals, revokes)", () => {
  it("matches the server suffix and the reference implementation", () => {
    expect(erc8021Suffix("bc_pa0gqlv1")).toBe(builderSuffix("bc_pa0gqlv1"));
    expect(OUR_DATA_SUFFIX).toBe(Attribution.toDataSuffix({ codes: ["bc_pa0gqlv1"] }));
  });
});
