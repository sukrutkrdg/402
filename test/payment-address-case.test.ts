import { describe, expect, it } from "vitest";
import { x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { getAddress } from "viem";
import { acceptAnyAddressCase } from "../src/lib/payment-address-case";

const BASE = "eip155:8453";
const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const ours = {
  scheme: "exact",
  network: BASE,
  amount: "2000",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: { name: "USD Coin", version: "2" },
} as const;
const oursSolana = {
  scheme: "exact",
  network: SOLANA,
  amount: "2000",
  asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  payTo: "4au4N67H9KpfqgPC5yEu15Ac6weHJVNnkRQnW7sucgHX",
  maxTimeoutSeconds: 300,
  extra: { feePayer: "BENrLoUbndxoNMUS5JXApGMtNykLjFXXixMtpDwDR9SP" },
} as const;

const plain = () => new x402ResourceServer().register(BASE, new ExactEvmScheme()).register(SOLANA, new ExactSvmScheme());
const payload = (accepted: object) =>
  ({ x402Version: 2, accepted, payload: { signature: "0x", authorization: {} } }) as never as Parameters<
    x402ResourceServer["findMatchingRequirements"]
  >[1];
const available = [ours, oursSolana] as never as Parameters<x402ResourceServer["findMatchingRequirements"]>[0];
const match = (accepted: object) => acceptAnyAddressCase(plain()).findMatchingRequirements(available, payload(accepted));

describe("payment options with a respelled address", () => {
  const vapi = { ...ours, payTo: getAddress(PAY_TO) };

  it("the library alone refuses the mixed-case copy vAPI sends", () => {
    expect(vapi.payTo).not.toBe(PAY_TO);
    expect(plain().findMatchingRequirements(available, payload(vapi))).toBeUndefined();
  });

  it("accepts it, and hands on our own spelling", () => {
    const p = payload(vapi);
    expect(acceptAnyAddressCase(plain()).findMatchingRequirements(available, p)).toEqual(ours);
    expect(p.accepted.payTo).toBe(PAY_TO);
    expect(p.accepted.asset).toBe(ours.asset);
  });

  it("accepts a lower-case asset and an exact copy", () => {
    expect(match({ ...ours, asset: ours.asset.toLowerCase() })).toEqual(ours);
    expect(match({ ...ours })).toEqual(ours);
    expect(match({ ...oursSolana })).toEqual(oursSolana);
  });

  it.each([
    ["another payee", { payTo: getAddress("0xfe21a68f21d556a3c4274a44c2fb5410c50cda1c") }],
    ["another token", { asset: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42" }],
    ["a lower amount", { amount: "1" }],
    ["another network", { network: "eip155:42161" }],
    ["another timeout", { maxTimeoutSeconds: 301 }],
    ["another scheme", { scheme: "upto" }],
    ["another token domain", { extra: { name: "Other", version: "2" } }],
  ])("still refuses %s", (_label, change) => {
    expect(match({ ...vapi, ...change })).toBeUndefined();
  });

  it("does not touch Solana, where letter case is part of the address", () => {
    expect(match({ ...oursSolana, payTo: oursSolana.payTo.toLowerCase() })).toBeUndefined();
  });
});
