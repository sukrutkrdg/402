import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { buildGuardPolicy, defaultChoices, GUARD_CHAINS } from "@/lib/guard-policy";
import { loadPolicy as load } from "../guard/src/policy.mjs";

// The two readers return slightly different shapes; the test looks at both.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loadPolicy = load as (raw: unknown) => any;
const EVM = "0x973A31858f4D2125f48C880542DA11a2796f12D6";
const SOL = "4au4N67H9KpfqgPC5yEu15Ac6weHJVNnkRQnW7sucgHX";
const payeeOn = (chain: string) => (chain === "solana" ? SOL : EVM);
const usd = (n: number) => BigInt(Math.round(n * 1e6)) * 1_000_000n;

describe("402 Guard rules builder", () => {
  it("offers every network the guard ships an example for", () => {
    const shipped = readdirSync("guard/examples").filter((f) => f !== "base-stocks.json").map((f) => f.replace(".json", "")).sort();
    expect(GUARD_CHAINS.map((c) => c.id).sort()).toEqual(shipped);
  });

  it.each(GUARD_CHAINS.map((c) => c.id))("makes a file the guard accepts, with the chosen limits: %s", (chain) => {
    const { policy, errors } = buildGuardPolicy({ ...defaultChoices(chain), payees: payeeOn(chain), payMax: "7.5", payDaily: "30", swapMax: "20", swapDaily: "60", slippagePct: "1.5", feeMax: "0.4" });
    expect(errors).toEqual([]);
    const read = loadPolicy(JSON.parse(JSON.stringify(policy)));
    expect(read.payees.size).toBe(1);
    expect(read.payments).toEqual({ maxUsd: usd(7.5), dailyUsd: usd(30) });
    expect(read.maxGasUsd).toBe(usd(0.4));
    if (read.swaps) {
      expect(read.swaps).toMatchObject({ maxUsd: usd(20), dailyUsd: usd(60), slippageBps: 150n });
      if (chain !== "solana") expect(read.approvals.maxUsd).toBe(usd(20));
    }
  });

  it.each(GUARD_CHAINS.map((c) => c.id))("leaves out what was switched off, and lists nobody by default: %s", (chain) => {
    const { policy } = buildGuardPolicy({ ...defaultChoices(chain), x402: false, swaps: false });
    const read = loadPolicy(JSON.parse(JSON.stringify(policy)));
    expect([read.x402, read.swaps, read.approvals ?? null, read.payees.size]).toEqual([null, null, null, 0]);
  });

  it("refuses bad input without repeating it", () => {
    const key = "ab".repeat(32);
    const bad = (patch: object) => buildGuardPolicy({ ...defaultChoices("base"), ...patch }).errors.join(" ");
    expect(bad({ payees: key })).toMatch(/Address 1 is not a valid Base address/);
    expect(bad({ payees: key })).not.toContain(key);
    expect(bad({ payees: SOL })).toMatch(/not a valid/);
    expect(bad({ payees: EVM.replace("973A", "973a") })).toMatch(/not a valid/);
    expect(bad({ payees: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })).toMatch(/token contract/);
    for (const v of ["", "-1", "1e9", "1,5", "Infinity", "$5"]) expect(bad({ payMax: v })).toMatch(/write a number/);
    expect(bad({ payMax: "50", payDaily: "10" })).toMatch(/lower than/);
    expect(bad({ slippagePct: "11" })).toMatch(/10%/);
    expect(buildGuardPolicy({ ...defaultChoices("solana"), payees: EVM }).errors).toHaveLength(1);
    expect(buildGuardPolicy({ ...defaultChoices("solana"), payees: "1".repeat(40) }).errors).toHaveLength(1);
  });

  it("does not change the examples it starts from", () => {
    const before = JSON.stringify(GUARD_CHAINS);
    buildGuardPolicy({ ...defaultChoices("base"), payees: EVM, swaps: false });
    expect(JSON.stringify(GUARD_CHAINS)).toBe(before);
  });
});
