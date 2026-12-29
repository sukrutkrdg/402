import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { recoveryMessage } from "@/lib/credits-recovery";

const { kvMock, recoverMock } = vi.hoisted(() => ({
  kvMock: {
    kvConfigured: vi.fn(),
    kvSetNx: vi.fn(),
    kvDel: vi.fn(),
  },
  recoverMock: vi.fn(),
}));
vi.mock("@/lib/kv", () => kvMock);
vi.mock("@/lib/credits", () => ({
  recoverCredits: recoverMock,
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimitKv: vi.fn().mockResolvedValue({ ok: true, retryAfterMs: 0 }),
  clientIp: vi.fn().mockReturnValue("203.0.113.8"),
}));

import { POST } from "@/app/api/credits/recover/route";

const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);

function request(signature: string, issuedAt: string) {
  return new NextRequest("https://402.test/api/credits/recover", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: owner.address, issuedAt, signature }),
  });
}

beforeEach(() => {
  const seen = new Set<string>();
  kvMock.kvConfigured.mockReturnValue(true);
  kvMock.kvSetNx.mockImplementation(async (key: string) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  kvMock.kvDel.mockResolvedValue(undefined);
  recoverMock.mockReset();
  recoverMock.mockResolvedValue({
    recoveredCents: 100,
    tokensMerged: 1,
    minted: { creditToken: `ck_${"a".repeat(36)}` },
  });
});

describe("recovery signature replay identity", () => {
  it("treats uppercase hex as the same signature", async () => {
    const issuedAt = new Date().toISOString();
    const message = recoveryMessage(owner.address, issuedAt);
    const signature = await owner.signMessage({ message });
    const upper = `0x${signature.slice(2).toUpperCase()}`;

    const first = await POST(request(signature, issuedAt));
    expect(first.status).toBe(200);

    const replay = await POST(request(upper, issuedAt));
    expect(replay.status).toBe(409);
    expect(recoverMock).toHaveBeenCalledTimes(1);
  });

  it("treats the other recovery-byte encoding as the same request", async () => {
    // viem accepts v = 0/1 as well as 27/28, so one signature has two valid spellings.
    const issuedAt = new Date().toISOString();
    const signature = await owner.signMessage({ message: recoveryMessage(owner.address, issuedAt) });
    const v = parseInt(signature.slice(-2), 16);
    const twin = signature.slice(0, -2) + (v - 27).toString(16).padStart(2, "0");
    expect((await POST(request(signature, issuedAt))).status).toBe(200);
    expect((await POST(request(twin, issuedAt))).status).toBe(409);
    expect(recoverMock).toHaveBeenCalledTimes(1);
  });
});