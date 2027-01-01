import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const sql = vi.hoisted(() => vi.fn());
vi.mock("@/lib/covalent", () => ({ cdpSql: sql }));

import { gasSponsor, paymasterAudit } from "@/lib/aa";
import { agentReputation } from "@/lib/agent-reputation";
import { decisionReceipt, isRefundable, withBaseReceipt } from "@/lib/envelope";

/**
 * No answer, no charge, for every service.
 *
 * On 2027-01-01 gas-payer took $0.05 and answered "unknown": one of its two data
 * reads had timed out, and the service had not set `receipt.refundable`. The rule
 * is now read from the answer itself, so forgetting the flag cannot bill anyone.
 */
const WALLET = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const V7 = "0x0000000071727de22e5e9d8baf0edac6f37da032";
beforeEach(() => {
  sql.mockReset(); // in braces: a function returned from here would be called as the clean-up step
});

describe("an answer of 'unknown' is never billed", () => {
  it.each([
    ["verdict", { verdict: "unknown", degraded: true }],
    ["verdict in capitals", { verdict: "UNKNOWN" }],
    ["decision", { decision: "unknown" }],
    ["reputation (deployer-rep)", { reputation: "unknown", reputationScore: 50 }],
    ["recommendation (compliance)", { recommendation: "unknown", sanctioned: null }],
    ["kya (know-your-agent)", { kya: "unknown" }],
  ])("%s", (_name, data) => {
    expect(isRefundable(data)).toBe(true);
    const sent = withBaseReceipt(data, "x", {}) as { receipt: Record<string, unknown> };
    expect(sent.receipt.refundable).toBe(true);
    expect(sent.receipt.refusal).toEqual({ reason: "upstream_data_unavailable", missing: [] });
  });

  it.each([
    ["a real verdict", { verdict: "clean" }],
    ["a real verdict on a partial read", { verdict: "self_paid", degraded: true }],
    ["an unknown in a side field", { verdict: "clean", trend: "unknown", addressType: "unknown" }],
    ["a decision reached without one of its inputs", { decision: "STOP", verdict: "unknown" }],
    ["a ready swap whose token check is an object", { decision: "GO", verdict: { verdict: "UNKNOWN" }, tx: {} }],
    ["a sentence that mentions the word", { recommendation: "Peg unknown to this feed." }],
    ["a list", [{ verdict: "unknown" }]],
    ["nothing", null],
  ])("still billed: %s", (_name, data) => {
    expect(isRefundable(data)).toBe(false);
  });

  it("leaves the last word to the service", () => {
    expect(isRefundable({ verdict: "unknown", receipt: { refundable: false } })).toBe(false);
    expect(isRefundable({ verdict: "HOLD", receipt: decisionReceipt({ endpoint: "x", params: {}, degraded: true }) })).toBe(true);
  });
});

describe("gas-payer", () => {
  const silent = (addr: string) => async (q: string) => (q.includes(addr) ? null : []);

  it("does not charge when an EntryPoint could not be read", async () => {
    sql.mockImplementation(silent(V7));
    const out = await gasSponsor({ wallet: WALLET });
    expect(out.verdict).toBe("unknown");
    expect(isRefundable(withBaseReceipt(out, "gas-payer", { wallet: WALLET }))).toBe(true);
  });

  it("asks a second time before giving up, and then answers", async () => {
    let first = true;
    sql.mockImplementation(async (q: string) => {
      if (!q.includes(V7) || !first) return [];
      first = false;
      return null;
    });
    const out = await gasSponsor({ wallet: WALLET });
    expect(out.verdict).not.toBe("unknown");
    expect(isRefundable(out)).toBe(false);
  });

  it("paymaster-check: a failed read throws, it does not say 'no activity'", async () => {
    sql.mockResolvedValue(null);
    await expect(paymasterAudit({ paymaster: WALLET })).rejects.toThrow(/unavailable/);
  });
});

it("agent-reputation does not charge when the chain data did not answer", async () => {
  sql.mockResolvedValue(null);
  const out = await agentReputation({ wallet: WALLET });
  expect(isRefundable(out)).toBe(true);
});
