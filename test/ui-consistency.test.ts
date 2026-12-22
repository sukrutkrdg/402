import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { NETWORK_LABEL, NETWORK_SHORT, NETWORKS } from "@/components/network-labels";

describe("shared UI metadata", () => {
  it("uses one network label in the header and footer", () => {
    expect(NETWORKS).toEqual(["Base", "Arbitrum", "Ethereum", "Optimism", "BNB Chain", "Polygon", "Avalanche", "Linea", "Unichain", "Sonic", "Scroll", "Berachain", "World Chain", "Robinhood", "NEAR", "Solana"]);
    expect(NETWORK_LABEL).toContain("Robinhood");
    const header = readFileSync(new URL("../src/components/ui/Header.tsx", import.meta.url), "utf8");
    const footer = readFileSync(new URL("../src/components/ui/Footer.tsx", import.meta.url), "utf8");
    expect(header).toContain("title={NETWORK_LABEL}");
    expect(header).toContain("{NETWORK_SHORT}");
    expect(NETWORK_SHORT).toBe("Base · Solana · +14 chains");
    expect(footer).toContain("{NETWORK_LABEL}");
    expect(header).toContain("brand-networks-full");
    expect(header).toContain("brand-networks-short");
    expect(header).toContain("{NETWORKS.length} chains");
  });

  it("shows the public builder code when the status API provides it", () => {
    const statusBar = readFileSync(new URL("../src/components/StatusBar.tsx", import.meta.url), "utf8");
    const statusRoute = readFileSync(new URL("../src/app/api/status/route.ts", import.meta.url), "utf8");
    expect(statusBar).toContain("status.appBuilderCode ?");
    expect(statusRoute).toContain("appBuilderCode");
    expect(statusRoute).toContain("getConfig()");
  });

  it("renders the theme control from the icon set", () => {
    const theme = readFileSync(new URL("../src/components/ThemeToggle.tsx", import.meta.url), "utf8");
    expect(theme).toContain('from "lucide-react"');
    expect(theme).not.toMatch(/🌙|☀️|🖥️/);
  });
});