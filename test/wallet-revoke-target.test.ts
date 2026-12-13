import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isRevokeTargetMismatch } from "@/lib/revoke-target";

describe("WalletProtect revoke controls", () => {
  const src = readFileSync(new URL("../src/components/WalletProtect.tsx", import.meta.url), "utf8");

  it("disables both revoke paths and shows a warning on a target mismatch", () => {
    expect(src).toMatch(/disabled=\{revoking !== null \|\| revokeMismatch\}/);
    expect(src).toMatch(/disabled=\{revoking === id \|\| revokeMismatch\}/);
    expect(src).toMatch(/revokeMismatch && \(/);
    expect(src).toMatch(/role="alert"/);
  });
});

describe("wallet revoke target", () => {
  const scanned = "0x1111111111111111111111111111111111111111";
  const other = "0x2222222222222222222222222222222222222222";

  it("flags a connected wallet that differs from the scanned wallet", () => {
    expect(isRevokeTargetMismatch(scanned, other)).toBe(true);
  });

  it("allows the same wallet regardless of address casing", () => {
    expect(isRevokeTargetMismatch(scanned, scanned.toUpperCase().replace("0X", "0x"))).toBe(false);
  });

  it("does not flag an invalid target or a disconnected wallet", () => {
    expect(isRevokeTargetMismatch("not-an-address", other)).toBe(false);
    expect(isRevokeTargetMismatch(scanned, undefined)).toBe(false);
  });
});