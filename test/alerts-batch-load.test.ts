import { beforeEach, describe, expect, it, vi } from "vitest";

const { kvMock } = vi.hoisted(() => ({
  kvMock: {
    kvGetMany: vi.fn(),
    kvGetManyResult: vi.fn(),
    kvGetResult: vi.fn(),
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
    kvMock.kvGetManyResult.mockResolvedValue({ ok: true, value: [JSON.stringify(first), null, "not json"] });
    const out = await getAlerts(["a", "b", "c"]);
    expect(kvMock.kvGetManyResult).toHaveBeenCalledTimes(1);
    expect(kvMock.kvGetManyResult).toHaveBeenCalledWith(["alert:a", "alert:b", "alert:c"]);
    expect(out).toEqual([first, null, null]);
  });

  it("a failed KV read is all-null, not an error", async () => {
    kvMock.kvGetManyResult.mockResolvedValue({ ok: false });
    expect(await getAlerts(["a", "b"])).toEqual([null, null]);
  });
});