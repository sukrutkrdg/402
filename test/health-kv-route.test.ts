import { describe, it, expect, afterEach, vi } from "vitest";

/**
 * /api/health/kv is what the outside monitor (site-watch.yml) reads to notice
 * a KV outage or an exhausted Upstash quota — the one failure the in-app
 * alerting cannot report, because it records incidents in KV.
 *
 * It must (1) say ok: false when KV is configured but refusing — including
 * Upstash's HTTP-200-with-error quota reply — (2) answer 200 either way so the
 * CDN caches it and a loop on the URL cannot burn the quota, and (3) spend
 * exactly one KV command per uncached probe.
 */

async function load(fetchImpl: ReturnType<typeof vi.fn>) {
  vi.resetModules();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://kv.test.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
  vi.stubEnv("REDIS_URL", "");
  vi.stubGlobal("fetch", fetchImpl);
  return (await import("@/app/api/health/kv/route")).GET;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("/api/health/kv", () => {
  it("reports ok when KV answers, with one command and a CDN-cacheable 200", async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, text: async () => JSON.stringify({ result: "PONG" }) });
    const GET = await load(f);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=600");
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.kv).toBe("ok");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("reports down when Upstash refuses with HTTP 200 + error (quota hit)", async () => {
    const f = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ error: "ERR max requests limit exceeded" }),
    });
    const GET = await load(f);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, kv: "down" });
    expect(body.detail).toContain("max requests limit");
  });

  it("reports down when KV is unreachable", async () => {
    const GET = await load(vi.fn().mockRejectedValue(new Error("network")));
    const body = await (await GET()).json();
    expect(body).toMatchObject({ ok: false, kv: "down" });
  });

  it("reports unconfigured when no KV env is set", async () => {
    vi.resetModules();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv("KV_REST_API_URL", "");
    vi.stubEnv("KV_REST_API_TOKEN", "");
    vi.stubEnv("REDIS_URL", "");
    const { GET } = await import("@/app/api/health/kv/route");
    const body = await (await GET()).json();
    expect(body).toMatchObject({ ok: false, kv: "unconfigured" });
  });
});
