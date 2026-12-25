import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { getService } from "@/lib/catalog";

describe("honeypot-check", () => {
  it("is token-verdict under the name agents search for: same handler, price and params", () => {
    const h = getService("honeypot-check")!;
    const v = getService("token-verdict")!;
    expect(h).toBeTruthy();
    expect(h.handler).toBe(v.handler);
    expect(h.price).toBe(v.price);
    expect(h.params.map((p) => p.name)).toEqual(v.params.map((p) => p.name));
    expect(h.description.toLowerCase().startsWith("honeypot check")).toBe(true);
  });
});
