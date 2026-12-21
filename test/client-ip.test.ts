import { describe, it, expect } from "vitest";
import { clientIp } from "@/lib/rate-limit";

/**
 * Who the caller is, when there are two proxies in front of us.
 *
 * 402.com.tr is proxied through Cloudflare into Vercel, so the connection
 * Vercel sees originates at a Cloudflare edge server. `x-vercel-forwarded-for`
 * reports that edge accurately — and it is not the caller. Edges and
 * connections vary, so requests from one machine arrived under a different
 * identity each time.
 *
 * Measured on 2026-09-14: four consecutive free-tier calls from one machine all
 * came back `x-free-tier: true, x-free-remaining: 0`, each counted as somebody's
 * first call of the day. Nothing was cached — `cf-cache-status: DYNAMIC` and
 * `x-vercel-cache: MISS` throughout — the counter was writing a fresh key every
 * time.
 *
 * Two guards were silently ineffective, not one: the free tier promises one call
 * per IP per day on every surface we publish and was giving them away without
 * limit, and the per-IP rate limit meant to blunt a DoS was bucketing by edge
 * connection. Both read this one function, which is why it is worth pinning.
 */

const req = (headers: Record<string, string>) => new Request("https://402.com.tr/api/x402/gas-oracle", { headers });

describe("clientIp behind Cloudflare", () => {
  it("prefers the Cloudflare header, because Vercel's reports the edge", () => {
    const ip = clientIp(
      req({
        "cf-connecting-ip": "203.0.113.7",
        "x-vercel-forwarded-for": "172.71.10.1", // a Cloudflare PoP
        "x-forwarded-for": "172.71.10.1",
      }),
    );
    expect(ip).toBe("203.0.113.7");
  });

  it("gives one identity to repeated calls that cross different edges", () => {
    // The exact shape of the bug: same caller, different Cloudflare PoP each
    // time. Before the fix these were three separate free-tier quotas.
    const seen = ["172.71.10.1", "104.23.99.4", "172.68.2.20"].map((edge) =>
      clientIp(req({ "cf-connecting-ip": "203.0.113.7", "x-vercel-forwarded-for": edge })),
    );
    expect(new Set(seen).size).toBe(1);
  });

  it("still falls back to the Vercel header off Cloudflare", () => {
    expect(clientIp(req({ "x-vercel-forwarded-for": "198.51.100.9" }))).toBe("198.51.100.9");
  });

  it("keeps the rest of the chain, in order", () => {
    expect(clientIp(req({ "x-real-ip": "198.51.100.22" }))).toBe("198.51.100.22");
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.33, 10.0.0.1" }))).toBe("198.51.100.33");
    expect(clientIp(req({}))).toBe("unknown");
  });

  it("takes the first hop of a list and trims it", () => {
    expect(clientIp(req({ "cf-connecting-ip": "  203.0.113.7  ", "x-vercel-forwarded-for": "172.71.10.1" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-vercel-forwarded-for": "198.51.100.9, 10.0.0.1" }))).toBe("198.51.100.9");
  });

  /**
   * The deployment also answers on its Vercel hostname, which Cloudflare never
   * proxies — there `cf-connecting-ip` is whatever the caller typed, and a new
   * value per call was a new free call, a new rate-limit bucket, and a way round
   * the bad-token block.
   */
  it("ignores a spoofed cf-connecting-ip on the vercel.app host", () => {
    const direct = (fake: string) =>
      clientIp(
        new Request("https://402-eight.vercel.app/api/x402/gas-oracle", {
          headers: { host: "402-eight.vercel.app", "cf-connecting-ip": fake, "x-vercel-forwarded-for": "198.51.100.9", "x-real-ip": "198.51.100.9" },
        }),
      );
    expect(direct("1.2.3.4")).toBe("198.51.100.9");
    expect(new Set(["1.1.1.1", "2.2.2.2", "3.3.3.3"].map(direct)).size).toBe(1);
    // Same with only the URL to go on (no Host header).
    expect(
      clientIp(new Request("https://402-eight.vercel.app/x", { headers: { "cf-connecting-ip": "1.2.3.4", "x-real-ip": "198.51.100.22" } })),
    ).toBe("198.51.100.22");
  });

  it("honours cf-connecting-ip on 402.com.tr and www.402.com.tr", () => {
    for (const host of ["402.com.tr", "www.402.com.tr", "402.com.tr:443", "402.COM.TR"]) {
      expect(
        clientIp(
          new Request("https://402.com.tr/api/x402/gas-oracle", {
            headers: { host, "cf-connecting-ip": "203.0.113.7", "x-vercel-forwarded-for": "172.71.10.1" },
          }),
        ),
      ).toBe("203.0.113.7");
    }
  });

  /**
   * Everything metered per caller resolves through here, so a regression is
   * never limited to the thing someone happens to be testing.
   */
  it("is the single source both the free tier and the rate limit read", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/app/api/x402/[service]/route.ts", "utf8");
    expect(route).toMatch(/const ip = clientIp\(req\)/);
    expect(route).toMatch(/consumeFree\(`free:\$\{ip\}:\$\{service\.id\}`\)/);
    expect(route, "no second way of deciding who the caller is").not.toMatch(
      /headers\.get\("x-forwarded-for"\)/,
    );
  });
});

describe("clientCountry host rule", () => {
  it("ignores a typed cf-ipcountry off the proxied host and uses Vercel geo", async () => {
    const { clientCountry } = await import("@/lib/rate-limit");
    const r = new Request("https://402-eight.vercel.app/api/x", {
      headers: { host: "402-eight.vercel.app", "cf-ipcountry": "TR", "x-vercel-ip-country": "US" },
    });
    expect(clientCountry(r)).toBe("US");
  });
  it("honours cf-ipcountry on 402.com.tr", async () => {
    const { clientCountry } = await import("@/lib/rate-limit");
    const r = new Request("https://402.com.tr/api/x", {
      headers: { host: "402.com.tr", "cf-ipcountry": "TR", "x-vercel-ip-country": "US", "x-vercel-forwarded-for": "2606:4700::6810:1" },
    });
    expect(clientCountry(r)).toBe("TR");
  });
});

describe("direct-to-Vercel connections with Host: 402.com.tr", () => {
  it("ignores cf-connecting-ip and cf-ipcountry when the peer is not a Cloudflare edge", async () => {
    const { clientIp, clientCountry } = await import("@/lib/rate-limit");
    const r = new Request("https://402.com.tr/api/x", {
      headers: { host: "402.com.tr", "cf-connecting-ip": "1.2.3.4", "cf-ipcountry": "TR", "x-vercel-forwarded-for": "198.51.100.9", "x-vercel-ip-country": "US" },
    });
    expect(clientIp(r)).toBe("198.51.100.9");
    expect(clientCountry(r)).toBe("US");
  });
  it("knows Cloudflare's v4 and v6 edges, and nothing else", async () => {
    const { isCloudflareIp } = await import("@/lib/rate-limit");
    for (const ip of ["172.71.10.1", "104.23.99.4", "162.159.0.1", "131.0.72.5", "2606:4700::6810:1", "2a06:98c7:ffff::1", "::ffff:172.64.0.1"]) expect(isCloudflareIp(ip)).toBe(true);
    for (const ip of ["198.51.100.9", "8.8.8.8", "172.72.0.1", "104.32.0.1", "2001:db8::1", "", "not-an-ip", "2606:4701::1"]) expect(isCloudflareIp(ip)).toBe(false);
  });
});
