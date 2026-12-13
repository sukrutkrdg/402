import { beforeEach, describe, expect, it, vi } from "vitest";

const { kvMock } = vi.hoisted(() => ({
  kvMock: {
    kvIncr: vi.fn(),
    kvGetNumber: vi.fn(),
    kvGetNumbers: vi.fn(),
    kvGetNumberStable: vi.fn(),
    kvLPush: vi.fn(),
    kvLRange: vi.fn(),
    kvSAdd: vi.fn(),
    kvSMembers: vi.fn(),
    kvPipeline: vi.fn(),
    kvBatch: vi.fn(),
    kvConfigured: vi.fn(),
    kvHIncrBy: vi.fn(),
    kvHGetAll: vi.fn(),
    ttlDue: vi.fn(),
    kvSoftBudgetExceeded: vi.fn(),
  },
}));
vi.mock("@/lib/kv", () => kvMock);

import { getUsage } from "@/lib/usage";

beforeEach(() => {
  vi.clearAllMocks();
  kvMock.kvConfigured.mockReturnValue(true);
  kvMock.kvSoftBudgetExceeded.mockReturnValue(false);
  kvMock.kvGetNumbers.mockResolvedValue([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  kvMock.kvGetNumberStable.mockResolvedValue(0);
  kvMock.kvGetNumber.mockResolvedValue(0);
  kvMock.kvLRange.mockResolvedValue([]);
  kvMock.kvSMembers.mockResolvedValue([]);
});

describe("usage reads", () => {
  it("fetches all per-service counters in one MGET batch", async () => {
    const result = await getUsage(["alpha", "beta"]);
    expect(kvMock.kvGetNumbers).toHaveBeenCalledTimes(1);
    expect(kvMock.kvGetNumbers).toHaveBeenCalledWith([
      "usage:total:alpha",
      "usage:paid:alpha",
      "usage:internal:alpha",
      "usage:preview:alpha",
      "usage:challenge:alpha",
      "usage:total:beta",
      "usage:paid:beta",
      "usage:internal:beta",
      "usage:preview:beta",
      "usage:challenge:beta",
    ]);
    expect(result.per).toEqual([
      { id: "beta", total: 6, paid: 7, internal: 8, preview: 9, challenge: 10 },
      { id: "alpha", total: 1, paid: 2, internal: 3, preview: 4, challenge: 5 },
    ]);
  });

  it("spends no KV reads when analytics are disabled", async () => {
    kvMock.kvSoftBudgetExceeded.mockReturnValue(true);
    const result = await getUsage(["alpha", "beta"]);
    expect(result.degraded).toBe(true);
    expect(kvMock.kvGetNumbers).not.toHaveBeenCalled();
    expect(kvMock.kvLRange).not.toHaveBeenCalled();
    expect(kvMock.kvSMembers).not.toHaveBeenCalled();
  });
});