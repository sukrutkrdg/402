import { afterEach, describe, expect, it, vi } from "vitest";

async function loadKv(result: unknown) {
  vi.resetModules();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://kv.test.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const kv = await import("@/lib/kv");
  return { kv, fetchMock };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("batched KV writes", () => {
  it("runs a command batch as one EVAL", async () => {
    const { kv, fetchMock } = await loadKv(3);
    await expect(kv.kvBatch([["INCR", "a"], ["EXPIRE", "a", 60]])).resolves.toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    const command = JSON.parse(String(init.body)) as unknown[];
    expect(command[0]).toBe("EVAL");
    expect(command[2]).toBe(0);
    expect(JSON.parse(String(command[3]))).toEqual([["INCR", "a"], ["EXPIRE", "a", 60]]);
  });

  it("writes a capped list with one EVAL instead of LPUSH + LTRIM", async () => {
    const { kv, fetchMock } = await loadKv(2);
    await expect(kv.kvLPush("events", "value", 100)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    const command = JSON.parse(String(init.body)) as unknown[];
    expect(command[0]).toBe("EVAL");
    // The list is KEYS[1]: "essential" KV mode judges a command by its first key and refuses keyless scripts.
    expect(command.slice(2)).toEqual([1, "events", "value", 99]);
    const { isEssentialKey, keyOf } = await import("@/lib/kv-budget");
    expect(isEssentialKey(keyOf(["EVAL", "", 1, "credits:refunds:stuck"]))).toBe(true);
  });
});