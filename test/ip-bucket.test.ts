import { describe, expect, it } from "vitest";
import { clientIp, ipBucket } from "@/lib/rate-limit";

describe("ipBucket: IPv6 is counted per /64", () => {
  it("collapses every address of one /64 to the same key", () => {
    const a = ipBucket("2a02:4780:1:2:aaaa:bbbb:cccc:dddd");
    expect(a).toBe("2a02:4780:1:2::/64");
    expect(ipBucket("2a02:4780:0001:0002::1")).toBe(a);
    expect(ipBucket("[2A02:4780:1:2:ffff::9]")).toBe(a);
    expect(ipBucket("2a02:4780:1:3::1")).not.toBe(a);
  });

  it("expands :: before taking the prefix", () => {
    expect(ipBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipBucket("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });

  it("leaves IPv4 alone and reads IPv4-mapped IPv6 as IPv4", () => {
    expect(ipBucket("203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("is idempotent (a forwarded bucket comes back unchanged)", () => {
    const b = ipBucket("2a02:4780:1:2::5");
    expect(ipBucket(b)).toBe(b);
  });

  it("does not throw on garbage", () => {
    expect(ipBucket("unknown")).toBe("unknown");
    expect(ipBucket("zz::zz")).toBe("zz::zz");
  });

  it("clientIp applies it", () => {
    const req = new Request("https://402-eight.vercel.app/x", { headers: { "x-vercel-forwarded-for": "2a02:4780:1:2:1234::1" } });
    expect(clientIp(req)).toBe("2a02:4780:1:2::/64");
  });
});
