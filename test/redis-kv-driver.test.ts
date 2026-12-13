import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = { instances: [] as any[], nextResult: null as unknown, throw: false };
  class RedisMock {
    calls: unknown[][] = [];
    constructor(public url: string, public options: unknown) {
      state.instances.push(this);
    }
    on() {
      return this;
    }
    async call(...args: unknown[]) {
      this.calls.push(args);
      if (state.throw) throw new Error("redis down");
      return state.nextResult;
    }
  }
  return { state, RedisMock };
});
vi.mock("ioredis", () => ({ default: h.RedisMock }));

async function loadKv(result: unknown = null) {
  vi.resetModules();
  h.state.instances.length = 0;
  h.state.nextResult = result;
  h.state.throw = false;
  vi.stubEnv("REDIS_URL", "rediss://default:secret@redis.example.com:6379");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  return await import("@/lib/kv");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("REDIS_URL driver", () => {
  it("uses the redis protocol for counters", async () => {
    const kv = await loadKv(5);
    expect(kv.kvConfigured()).toBe(true);
    await expect(kv.kvIncr("counter")).resolves.toBe(5);
    expect(h.state.instances[0].calls).toEqual([["INCR", "counter"]]);
  });

  it("uses MGET for batched reads", async () => {
    const kv = await loadKv(["7", null]);
    await expect(kv.kvGetNumbers(["a", "b"])).resolves.toEqual([7, 0]);
    expect(h.state.instances[0].calls).toEqual([["MGET", "a", "b"]]);
  });

  it("uses EVAL for write batches", async () => {
    const kv = await loadKv(2);
    await expect(kv.kvBatch([["INCR", "a"], ["EXPIRE", "a", 60]])).resolves.toBe(2);
    const [command, script, keyCount, payload] = h.state.instances[0].calls[0] as string[];
    expect(command).toBe("EVAL");
    expect(keyCount).toBe("0");
    expect(JSON.parse(payload)).toEqual([["INCR", "a"], ["EXPIRE", "a", 60]]);
    expect(script).toContain("redis.call");
  });

  it("reports checked writes", async () => {
    const kv = await loadKv("OK");
    await expect(kv.kvSetChecked("k", "v", 60)).resolves.toEqual({ ok: true });
    expect(h.state.instances[0].calls).toEqual([["SET", "k", "v", "EX", "60"]]);
  });

  it("fails closed when redis is unreachable", async () => {
    h.state.throw = true;
    const kv = await loadKv();
    await expect(kv.kvIncr("counter")).resolves.toBeNull();
    await expect(kv.kvSetNx("lock", 60)).resolves.toBe(false);
  });

  it("does not apply Upstash's command-budget throttle to a fixed-cost redis", async () => {
    vi.stubEnv("KV_DAILY_SOFT_BUDGET", "0");
    const kv = await loadKv(1);
    await kv.kvIncr("counter");
    expect(kv.kvSoftBudgetExceeded()).toBe(false);
  });
});