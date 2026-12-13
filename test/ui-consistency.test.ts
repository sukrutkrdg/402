import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { NETWORK_LABEL, NETWORKS } from "@/components/network-labels";

describe("shared UI metadata", () => {
  it("uses one five-network label in the header and footer", () => {
    expect(NETWORKS).toEqual(["Base", "Arbitrum", "Robinhood", "NEAR", "Solana"]);
    expect(NETWORK_LABEL).toContain("Robinhood");
    const header = readFileSync(new URL("../src/components/ui/Header.tsx", import.meta.url), "utf8");
    const footer = readFileSync(new URL("../src/components/ui/Footer.tsx", import.meta.url), "utf8");
    expect(header).toContain("{NETWORK_LABEL}");
    expect(footer).toContain("{NETWORK_LABEL}");
  });

  it("renders the theme control from the icon set", () => {
    const theme = readFileSync(new URL("../src/components/ThemeToggle.tsx", import.meta.url), "utf8");
    expect(theme).toContain('from "lucide-react"');
    expect(theme).not.toMatch(/🌙|☀️|🖥️/);
  });
});