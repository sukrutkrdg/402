import { beforeEach, describe, expect, it, vi } from "vitest";

const { kvMock } = vi.hoisted(() => ({
  kvMock: {
    kvConfigured: vi.fn(() => true),
    kvSoftBudgetExceeded: vi.fn(() => true),
    kvGet: vi.fn(),
    kvSet: vi.fn(),
    kvIncrBy: vi.fn(),
    kvHIncrBy: vi.fn(),
    kvHGetAll: vi.fn(),
    kvSAdd: vi.fn(),
    kvSMembers: vi.fn(),
    kvLPush: vi.fn(),
    kvLRange: vi.fn(),
    kvExpire: vi.fn(),
    ttlDue: vi.fn(() => false),
    kvBatch: vi.fn(),
  },
}));
vi.mock("@/lib/kv", () => kvMock);

import { readFailures, readHealth } from "@/lib/health";
import { readAlertFirings, readFeed, readScans, recordAlertFiring, recordPaidCall, recordScan } from "@/lib/live-events";
import { recordExternalRevenue } from "@/lib/keepalive-economics";
import { loadSample, saveSample } from "@/lib/sample-cache";
import { sinceLastCheck } from "@/lib/since-last";
import { returningCallerNote } from "@/lib/repeat-caller";

beforeEach(() => {
  vi.clearAllMocks();
  kvMock.kvSoftBudgetExceeded.mockReturnValue(true);
});

describe("analytics budget gate", () => {
  it("stops non-essential writes and reads when analytics are off", async () => {
    await recordPaidCall("token-risk", 5);
    await recordAlertFiring({ type: "rug_warning", token: `0x${"1".repeat(40)}`, changePct: -50 });
    await recordScan({
      token: `0x${"1".repeat(40)}`,
      symbol: "T",
      verdict: "scored",
      level: "low",
      score: 1,
      sellSideFlags: [],
      riskSignals: [],
      sources: [],
      sourcesMissing: [],
      degraded: false,
      attestationTx: null,
    });
    expect(kvMock.kvLPush).not.toHaveBeenCalled();

    await expect(readFeed()).resolves.toEqual([]);
    await expect(readScans()).resolves.toEqual([]);
    await expect(readAlertFirings()).resolves.toEqual([]);
    expect(kvMock.kvLRange).not.toHaveBeenCalled();
  });

  it("skips samples, retention and returning-caller reads", async () => {
    await saveSample("token-risk", { verdict: "GO" });
    await expect(loadSample("token-risk")).resolves.toBeNull();
    await expect(sinceLastCheck("src", "0x1", 10, "low")).resolves.toBeNull();
    await expect(returningCallerNote("token-risk", "payer", "https://402.com.tr")).resolves.toBeNull();
    expect(kvMock.kvGet).not.toHaveBeenCalled();
    expect(kvMock.kvSet).not.toHaveBeenCalled();
  });

  it("keeps the demand counters but skips the live feed", async () => {
    await recordExternalRevenue(30, "token-risk", "0xabc", "base");
    expect(kvMock.kvIncrBy).toHaveBeenCalledWith("external:revenue:mills", 30);
    expect(kvMock.kvIncrBy).toHaveBeenCalledWith("external:calls", 1);
    expect(kvMock.kvHIncrBy).toHaveBeenCalledWith("external:calls:svc", "token-risk", 1);
    expect(kvMock.kvSAdd).toHaveBeenCalledTimes(1);
    expect(kvMock.kvLPush).not.toHaveBeenCalled();
  });

  it("does not spend health reads when the analytics budget is off", async () => {
    await expect(readHealth(7)).rejects.toThrow(/disabled/);
    await expect(readFailures()).resolves.toEqual({});
    expect(kvMock.kvHGetAll).not.toHaveBeenCalled();
    expect(kvMock.kvLRange).not.toHaveBeenCalled();
  });
});