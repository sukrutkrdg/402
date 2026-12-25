import { describe, it, expect, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));

const A = "0xcdf2676525ce4c0716d19fcfd43066ee1489c365";
const B = "0xa13ac0cedee89fd26b4b60f0371cae0ed48017bf";

describe("OWN_WALLETS_EXTRA", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("adds wallets from the second variable to the first", async () => {
    vi.stubEnv("OWN_WALLETS", A);
    vi.stubEnv("OWN_WALLETS_EXTRA", ` ${B.toUpperCase().replace("0X", "0x")} , not-an-address`);
    const { getConfig } = await import("@/lib/config");
    const own = getConfig().ownWallets;
    expect(own).toContain(A);
    expect(own).toContain(B);
    expect(own.every((w) => /^0x[0-9a-f]{40}$/.test(w))).toBe(true);
  });
});
