import { describe, it, expect, beforeEach } from "vitest";
import type { PublicClient } from "viem";
import { SETTLER_REGISTRY, zeroExSettlers, _resetSettlerCache } from "@/lib/zeroex-settler";

const CUR = "0x7130a552999C7e2cae6B38F9336e90c457ABD47d";
const PREV = "0x103502909141F7025a94b7b99A276dCD128e21a8";

function client(answers: { ownerOf?: string | Error; prev?: string | Error }, calls: string[] = []) {
  return () =>
    ({
      readContract: async ({ address, functionName, args }: { address: string; functionName: string; args: bigint[] }) => {
        calls.push(`${address}:${functionName}(${args[0]})`);
        const a = answers[functionName as "ownerOf" | "prev"];
        if (a instanceof Error || a === undefined) throw a ?? new Error("revert");
        return a;
      },
    }) as unknown as PublicClient;
}

beforeEach(() => _resetSettlerCache());

describe("zeroExSettlers", () => {
  it("reads token id 2 (taker-submitted) from the registry: current + previous, lowercase", async () => {
    const calls: string[] = [];
    const s = await zeroExSettlers(8453, client({ ownerOf: CUR, prev: PREV }, calls));
    expect([...s!]).toEqual([CUR.toLowerCase(), PREV.toLowerCase()]);
    expect(calls).toEqual([`${SETTLER_REGISTRY}:ownerOf(2)`, `${SETTLER_REGISTRY}:prev(2)`]);
  });
  it("caches per chain", async () => {
    const calls: string[] = [];
    await zeroExSettlers(8453, client({ ownerOf: CUR, prev: PREV }, calls));
    await zeroExSettlers(8453, client({ ownerOf: CUR, prev: PREV }, calls));
    expect(calls.length).toBe(2);
  });
  it("keeps the current one when prev cannot be read; drops the zero address", async () => {
    expect([...(await zeroExSettlers(1, client({ ownerOf: CUR, prev: new Error("x") })))!]).toEqual([CUR.toLowerCase()]);
    expect([...(await zeroExSettlers(10, client({ ownerOf: CUR, prev: "0x0000000000000000000000000000000000000000" })))!]).toEqual([CUR.toLowerCase()]);
  });
  it("null when the registry cannot be read (the guard then refuses the 0x route)", async () => {
    expect(await zeroExSettlers(56, client({ ownerOf: new Error("rpc down") }))).toBeNull();
  });
});
