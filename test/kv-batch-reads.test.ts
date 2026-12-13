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

describe("batched KV reads", () => {
  it("reads many keys with one MGET command", async () => {
    const { kv, fetchMock } = await loadKv(["1", null, "3"]);
    await expect(kv.kvGetMany(["a", "b", "c"])).resolves.toEqual(["1", null, "3"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual(["MGET", "a", "b", "c"]);
  });

  it("maps missing values to zero for numeric counters", async () => {
    const { kv, fetchMock } = await loadKv(["12", null, "7"]);
    await expect(kv.kvGetNumbers(["a", "b", "c"])).resolves.toEqual([12, 0, 7]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns an empty result without a command for no keys", async () => {
    const { kv, fetchMock } = await loadKv([]);
    await expect(kv.kvGetMany([])).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});