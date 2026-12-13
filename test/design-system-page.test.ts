import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("design system route", () => {
  it("is noindex and keeps the pulse explicitly illustrative", () => {
    const page = readFileSync(new URL("../src/app/design-system/page.tsx", import.meta.url), "utf8");
    const pulse = readFileSync(new URL("../src/components/ui/NetworkPulse.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
    expect(page).toMatch(/index:\s*false/);
    expect(pulse).toMatch(/Illustrative · demo/);
    expect(css).toMatch(/prefers-reduced-motion/);
  });
});