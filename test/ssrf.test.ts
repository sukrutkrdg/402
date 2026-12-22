import { describe, it, expect, vi, beforeEach } from "vitest";

// Control DNS resolution so we can exercise the "hostname resolves to a private
// address" branch without real network.
const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import { assertSafeWebhook } from "@/lib/alerts";
import { isPrivateIp } from "@/lib/ssrf";

describe("isPrivateIp", () => {
  it.each([
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::7f00:1",
    "::127.0.0.1",
    "fe80::1",
    "fc00::1",
    "ff02::1",
    "2001:db8::1",
    "224.0.0.1",
    "255.255.255.255",
    "192.0.0.170",
    "192.0.2.1",
    "198.18.0.1",
    "198.19.255.254",
    "198.51.100.7",
    "203.0.113.9",
    "240.0.0.1",
    "64:ff9b:1::a00:1",
    "100::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "2002:a9fe:a9fe::1",
    "2002:7f00:1::",
  ])("classifies %s as private", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "::ffff:8.8.8.8", "2606:4700:4700::1111", "198.20.0.1", "2002:808:808::1", "2001:4860:4860::8888"])("allows public %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

describe("assertSafeWebhook (SSRF guard)", () => {
  beforeEach(() => lookupMock.mockReset());

  it.each([
    "https://[::ffff:127.0.0.1]/hook",
    "https://[::ffff:169.254.169.254]/hook",
    "https://[::ffff:7f00:1]/hook",
    "https://[64:ff9b::7f00:1]/hook",
    "https://[::127.0.0.1]/hook",
    "https://[fe80::1]/hook",
  ])("rejects normalized IPv6 private literal %s", async (url) => {
    await expect(assertSafeWebhook(url)).rejects.toThrow(/private\/internal/);
  });

  it("rejects non-https URLs", async () => {
    await expect(assertSafeWebhook("http://example.com/hook")).rejects.toThrow();
  });

  it("rejects localhost", async () => {
    await expect(assertSafeWebhook("https://localhost/hook")).rejects.toThrow();
  });

  it("rejects the cloud-metadata IP literal", async () => {
    await expect(assertSafeWebhook("https://169.254.169.254/latest")).rejects.toThrow();
  });

  it("rejects private IPv4 literals", async () => {
    await expect(assertSafeWebhook("https://10.0.0.5/hook")).rejects.toThrow();
    await expect(assertSafeWebhook("https://192.168.1.1/hook")).rejects.toThrow();
  });

  it("rejects a hostname that resolves to a private address", async () => {
    lookupMock.mockResolvedValue([{ address: "10.1.2.3", family: 4 }]);
    await expect(assertSafeWebhook("https://evil.example.com/hook")).rejects.toThrow();
  });

  it("accepts a hostname that resolves to a public address", async () => {
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const url = await assertSafeWebhook("https://good.example.com/hook");
    expect(url.hostname).toBe("good.example.com");
  });
});
