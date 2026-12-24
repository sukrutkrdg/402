import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { impersonationFlag } from "@/lib/arb-services";

describe("Robinhood Chain USDG impersonator flag", () => {
  it("flags a token calling itself USDG at a non-canonical address (the live 0x0A3B…954F case)", () => {
    expect(impersonationFlag("4663", "0x0A3B763d66c0e8c7555c986A3701E1DC1Bf3954F", "USDG", "Paxos USDG")).toMatch(/Impersonates USDG/);
  });
  it("passes Paxos's canonical USDG", () => {
    expect(impersonationFlag("4663", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "USDG", "USDG")).toBeNull();
  });
  it("ignores other symbols and other chains", () => {
    expect(impersonationFlag("4663", "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34", "USDe", "USDe")).toBeNull();
    expect(impersonationFlag("4663", "0x1111111111111111111111111111111111111111", "USDGX", null)).toBeNull();
    expect(impersonationFlag("42161", "0x1111111111111111111111111111111111111111", "USDG", null)).toBeNull();
  });
});
