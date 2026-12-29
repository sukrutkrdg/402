import { describe, expect, it } from "vitest";
import { NAV_GROUPS, FOOTER_LINKS, CTA_LINK } from "@/components/nav-links";

const allHrefs = new Set([
  ...NAV_GROUPS.flatMap((group) => group.links.map((link) => link.href)),
  ...FOOTER_LINKS.flatMap((group) => group.links.map((link) => link.href)),
  CTA_LINK.href,
]);

describe("redesigned navigation", () => {
  it("keeps every existing public page reachable", () => {
    for (const href of [
      "/",
      "/services",
      "/app",
      "/wallet-check",
      "/guard",
      "/stocks",
      "/near",
      "/swap",
      "/credits",
      "/agents",
      "/fleet",
      "/partners",
      "/dashboard",
      "/playground",
      "/terminal",
      "/workflows",
      "/leaderboard",
      "/radar",
      "/scout",
      "/status",
      "/embed",
      "/terms",
      "/privacy",
    ]) {
      expect(allHrefs.has(href), `${href} must stay reachable`).toBe(true);
    }
  });

  it("gives the primary token-check CTA a stable target", () => {
    expect(CTA_LINK).toEqual({ href: "/app", label: "Check a token" });
  });
});