import { beforeEach, describe, expect, it, vi } from "vitest";

const { kvMock } = vi.hoisted(() => ({
  kvMock: {
    kvGetMany: vi.fn(),
    kvGet: vi.fn(),
    kvSet: vi.fn(),
    kvSAdd: vi.fn(),
    kvSRem: vi.fn(),
    kvSMembers: vi.fn(),
    kvConfigured: vi.fn(() => true),
  },
}));
vi.mock("@/lib/kv", () => kvMock);

import { getAlerts } from "@/lib/alerts";

beforeEach(() => vi.clearAllMocks());

describe("alert batch loading", () => {
  it("loads the whole active set with one MGET", async () => {
    const first = { id: "a", token: "0x1" };
    kvMock.kvGetMany.mockResolvedValue([JSON.stringify(first), null, "not json"]);
    const out = await getAlerts(["a", "b", "c"]);
    expect(kvMock.kvGetMany).toHaveBeenCalledWith(["alert:a", "alert:b", "alert:c"]);
    expect(out).toEqual([first, null, null]);
  });
});