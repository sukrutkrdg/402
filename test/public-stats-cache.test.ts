import { beforeEach, describe, expect, it, vi } from "vitest";

const { usageMock } = vi.hoisted(() => ({
  usageMock: {
    getCallsServed: vi.fn(),
    getPaidServed: vi.fn(),
  },
}));
vi.mock("@/lib/usage", () => usageMock);

import { resetSnapshots } from "@/lib/snapshot";
import { GET } from "@/app/api/public-stats/route";

beforeEach(() => {
  vi.clearAllMocks();
  resetSnapshots();
  usageMock.getCallsServed.mockResolvedValue(123);
  usageMock.getPaidServed.mockResolvedValue(45);
});

describe("public stats caching", () => {
  it("coalesces repeated reads so crawlers do not multiply KV commands", async () => {
    const first = await (await GET()).json();
    const second = await (await GET()).json();
    expect(first).toMatchObject({ callsServed: 123, paidServed: 45 });
    expect(first.services).toBeGreaterThan(0);
    expect(second).toEqual(first);
    expect(usageMock.getCallsServed).toHaveBeenCalledTimes(1);
    expect(usageMock.getPaidServed).toHaveBeenCalledTimes(1);
  });
});