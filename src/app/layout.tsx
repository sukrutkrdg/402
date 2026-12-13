import type { Metadata } from "next";
import "./globals.css";
import { Geist, Geist_Mono } from "next/font/google";
import { getBaseAppId, getSiteUrl } from "@/lib/config";
import FarcasterReady from "@/components/FarcasterReady";
import { SiteHeader } from "@/components/ui/Header";
import { SiteFooter } from "@/components/ui/Footer";

const geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap" });
const baseAppId = getBaseAppId();
const SITE_URL = getSiteUrl();

// Farcaster Mini App embed — renders the URL as a launchable card in feeds.
const miniappEmbed = {
  version: "1",
  imageUrl: `${SITE_URL}/brand/embed`,
  button: {
    title: "Open x402 Bazaar",
    action: {
      type: "launch_miniapp",
      url: SITE_URL,
      name: "x402 Bazaar",
      splashImageUrl: `${SITE_URL}/brand/splash`,
      splashBackgroundColor: "#07080a",
    },
  },
};
const frameEmbed = {
  ...miniappEmbed,
  button: { ...miniappEmbed.button, action: { ...miniappEmbed.button.action, type: "launch_frame" } },
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "x402 Bazaar — Pay-per-call API marketplace on Base, Arbitrum, Robinhood, NEAR & Solana",
  description:
    "A pay-per-call API marketplace for agents on Base, Arbitrum, Robinhood, NEAR and Solana, powered by x402 and Base Builder Codes. Check SPL tokens on Solana and ERC-20s on Base; every payment settles in USDC, attributed onchain via ERC-8021.",
  applicationName: "x402 Bazaar",
  alternates: { canonical: SITE_URL },
  openGraph: {
    type: "website",
    siteName: "x402 Bazaar",
    url: SITE_URL,
    title: "x402 Bazaar — Pay-per-call API marketplace on Base, Arbitrum, Robinhood, NEAR & Solana",
    description:
      "Pay-per-call APIs for AI agents on Base, Arbitrum, Robinhood, NEAR and Solana. Pay a tiny USDC micro-payment per call over x402 — no keys, no signup.",
  },
  twitter: {
    card: "summary_large_image",
    title: "x402 Bazaar — Pay-per-call APIs on Base, Arbitrum, Robinhood, NEAR & Solana",
    description: "Pay-per-call APIs for AI agents. USDC over x402, no keys. MCP-ready.",
  },
  other: {
    // Base App verification / discovery tag. Distinct from the x402 Builder Code.
    ...(baseAppId ? { "base:app_id": baseAppId } : {}),
    // Farcaster Mini App embed (with fc:frame for backward compatibility).
    "fc:miniapp": JSON.stringify(miniappEmbed),
    "fc:frame": JSON.stringify(frameEmbed),
  },
};

export const viewport = { themeColor: "#0052ff" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <head>
        <meta name="color-scheme" content="light dark" />
        {/* Google AdSense. Kept as a plain tag (not next/script) so it lands in the
            server-rendered HTML — the AdSense crawler reads the raw response when
            it verifies the site, and a client-injected tag can be missed. */}
        <script
          async
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6789973356871306"
          crossOrigin="anonymous"
        />
        {/* Apply the saved theme before paint to avoid a flash of the wrong theme. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('theme')||'system';var d=t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('light',!d);}catch(e){}})();`,
          }}
        />
        {/* Universal JSON-LD Structured Schema for AI Agents & Search Crawlers */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "WebSite",
                  "@id": `${SITE_URL}/#website`,
                  "url": SITE_URL,
                  "name": "x402 Bazaar",
                  "description": "Autonomous AI Agent API & Data Marketplace on Base",
                  "publisher": {
                    "@type": "Organization",
                    "name": "x402 Bazaar",
                    "url": SITE_URL,
                  },
                },
                {
                  "@type": "WebAPI",
                  "@id": `${SITE_URL}/#webapi`,
                  "name": "x402 Bazaar API Suite",
                  "description": "Pay-per-call microservices for AI agents on Base, Arbitrum, Robinhood, NEAR and Solana, paid with x402 (USDC), with ERC-8021 builder attribution.",
                  "documentation": `${SITE_URL}/agents`,
                  "provider": {
                    "@type": "Organization",
                    "name": "x402 Bazaar",
                  },
                },
                {
                  "@type": "SoftwareApplication",
                  "name": "x402-bazaar Developer CLI & Python SDK",
                  "operatingSystem": "All",
                  "applicationCategory": "DeveloperApplication",
                  "softwareVersion": "1.0.0",
                },
              ],
            }),
          }}
        />
      </head>
<body className="min-h-screen antialiased">
        <FarcasterReady />
        <SiteHeader />
        <main className="mx-auto max-w-6xl px-5 py-8">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
