import { beforeEach, describe, expect, it, vi } from "vitest";

const { kvMock } = vi.hoisted(() => ({
  kvMock: {
    kvConfigured: vi.fn(),
    kvIncr: vi.fn(),
  },
}));
vi.mock("@/lib/kv", () => kvMock);

import { rateLimitKv } from "@/lib/rate-limit";

beforeEach(() => {
  vi.clearAllMocks();
  kvMock.kvConfigured.mockReturnValue(true);
  kvMock.kvIncr.mockResolvedValue(3);
});

describe("rateLimitKv negative cache", () => {
  it("does not spend another KV command on an already-blocked key", async () => {
    const key = `blocked-${Math.random()}`;
    const first = await rateLimitKv(key, 2, 60);
    const second = await rateLimitKv(key, 2, 60);
    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
    expect(second.retryAfterMs).toBeGreaterThan(0);
    expect(kvMock.kvIncr).toHaveBeenCalledTimes(1);
  });
});