import { describe, it, expect, beforeEach } from "vitest";
import {
  DAY_HARD,
  DAY_SOFT,
  MONTH_HARD,
  MONTH_SOFT,
  isEssentialKey,
  keyOf,
  kvMode,
  maybeFlush,
  noteCommand,
  prefixOf,
  refuseCommand,
  __test,
} from "@/lib/kv-budget";

describe("kv budget", () => {
  beforeEach(() => __test.reset());

  it("keeps a normal month under the free 500K cap", () => {
    expect(DAY_SOFT * 31).toBeLessThan(500_000);
    expect(MONTH_HARD).toBeLessThan(500_000);
    expect(MONTH_SOFT).toBeLessThan(MONTH_HARD);
    expect(DAY_SOFT).toBeLessThan(DAY_HARD);
  });

  it("switches mode on the shared totals", () => {
    expect(kvMode()).toBe("normal");
    __test.reset(DAY_SOFT, 0);
    expect(kvMode()).toBe("shed");
    __test.reset(0, MONTH_SOFT);
    expect(kvMode()).toBe("shed");
    __test.reset(DAY_HARD, 0);
    expect(kvMode()).toBe("essential");
    __test.reset(0, MONTH_HARD);
    expect(kvMode()).toBe("essential");
  });

  it("in essential mode lets only money-path keys through", () => {
    __test.reset(0, MONTH_HARD);
    expect(refuseCommand(["GET", "sample:token-verdict"])).toBe(true);
    expect(refuseCommand(["INCR", "rl:x402:1.2.3.4:99"])).toBe(true);
    expect(refuseCommand(["LPUSH", "verdicts:ledger", "x"])).toBe(true);
    expect(refuseCommand(["SET", "x402:auth:abc", "1", "NX", "EX", 900])).toBe(false);
    expect(refuseCommand(["EVAL", "script", 1, "credit:abc", 5])).toBe(false);
    expect(refuseCommand(["SET", "near:order:1", "{}"])).toBe(false);
    expect(refuseCommand(["SET", "ethcredit:tx:0xabc", "1", "NX", "EX", 180])).toBe(false);
    expect(refuseCommand(["SET", "ethcredit:order:abc123", "{}"])).toBe(false);
    expect(refuseCommand(["SET", "ethcredit:utag:0x1111:5001234", "1", "NX", "EX", 86400])).toBe(false);
    expect(refuseCommand(["SET", "onchain:order:abc123", "{}"])).toBe(false);
    expect(refuseCommand(["SET", "onchain:utag:0x1111:30123", "1", "NX", "EX", 3600])).toBe(false);
    expect(refuseCommand(["SET", "credit:refund:crf_123", "{}"])).toBe(false);
    expect(refuseCommand(["LPUSH", "credits:refunds:pending", "crf_123"])).toBe(false);
    expect(refuseCommand(["PING"])).toBe(false);
    __test.reset();
    expect(refuseCommand(["GET", "sample:token-verdict"])).toBe(false);
  });

  it("reads the key of EVAL and plain commands", () => {
    expect(keyOf(["GET", "a:b"])).toBe("a:b");
    expect(keyOf(["EVAL", "s", 1, "credit:x"])).toBe("credit:x");
    expect(keyOf(["EVAL", "s", 0, "[]"])).toBe("eval:batch");
    expect(isEssentialKey("fleet:spend:1")).toBe(true);
    expect(prefixOf("rl:x402:1.2.3.4:123456")).toBe("rl:x402");
    expect(prefixOf("credit:abcdef0123456789")).toBe("credit:*");
  });

  it("flushes once enough is pending and adopts the returned totals", async () => {
    const sent: (string | number)[][] = [];
    for (let i = 0; i < 299; i++) noteCommand(["GET", "sample:x"]);
    maybeFlush(async (a) => {
      sent.push(a);
      return [1, 1];
    });
    expect(sent).toHaveLength(0);
    noteCommand(["GET", "sample:x"]);
    maybeFlush(async (a) => {
      sent.push(a);
      return [MONTH_HARD + 1, 10];
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toBe("EVAL");
    expect(sent[0][5]).toBe(300);
    expect(kvMode()).toBe("essential");
  });
});
