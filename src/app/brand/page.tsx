import type { Metadata } from "next";
import { ArrowUpRight, Download, Image as ImageIcon, Palette } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata: Metadata = pageMetadata({
  path: "/brand",
  title: "Brand assets — x402 Bazaar",
  description: "Official x402 Bazaar marks, app icons, share cards and launch screens for integrations and listings.",
});

const ASSETS = [
  { href: "/brand/icon", name: "App icon", detail: "1024 × 1024 · square" },
  { href: "/brand/thumbnail", name: "Thumbnail", detail: "1200 × 630 · social card" },
  { href: "/brand/embed", name: "Mini App embed", detail: "1200 × 800 · share card" },
  { href: "/brand/splash", name: "Splash", detail: "200 × 200 · launch screen" },
  { href: "/brand/shot1", name: "Screenshot · hero", detail: "1284 × 2778 · App Store" },
  { href: "/brand/shot2", name: "Screenshot · marketplace", detail: "1284 × 2778 · App Store" },
  { href: "/brand/shot3", name: "Screenshot · attribution", detail: "1284 × 2778 · App Store" },
];

const COLORS = [
  ["Accent", "var(--accent)"],
  ["Success", "var(--success)"],
  ["Warning", "var(--warning)"],
  ["Danger", "var(--danger)"],
  ["Surface", "var(--surface-strong)"],
];

export default function BrandPage() {
  return (
    <div className="flex flex-col">
      <PageHero
        icon={Palette}
        eyebrow="Brand"
        title="Marks, cards and launch assets"
        description="Official x402 Bazaar assets for integrations, directories and launch surfaces. Every link below serves the current generated asset."
      />

      <section className="page-section flex flex-col gap-4">
        <h2 className="page-section-title"><ImageIcon size={17} aria-hidden="true" /> Identity</h2>
        <div className="page-panel flex flex-wrap items-center gap-5">
          <span className="brand-mark" style={{ width: "4rem", height: "4rem", fontSize: "1rem" }}>402</span>
          <div>
            <div className="text-xl font-bold tracking-tight">x402 Bazaar</div>
            <div className="page-small page-muted">Pay-per-call APIs for agents · Base · Arbitrum · Ethereum · Optimism · BNB Chain · Polygon · Avalanche · Linea · Unichain · Sonic · Scroll · Berachain · World Chain · Robinhood · NEAR · Solana</div>
          </div>
        </div>
        <div className="page-grid page-grid-2">
          <div className="page-panel">
            <div className="label">Typography</div>
            <p className="mt-3 text-2xl font-semibold tracking-tight">Geist Sans</p>
            <p className="page-small page-muted">Interface copy, headings and navigation.</p>
            <p className="mt-3 font-mono text-sm">Geist Mono</p>
            <p className="page-small page-muted">Prices, hashes, protocol labels and verdicts.</p>
          </div>
          <div className="page-panel">
            <div className="label">Signal colors</div>
            <div className="mt-3 grid grid-cols-5 gap-2">
              {COLORS.map(([name, color]) => (
                <div key={name} className="flex flex-col gap-1">
                  <span className="brand-swatch" style={{ background: color }} />
                  <span className="page-small page-muted">{name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="page-section flex flex-col gap-4">
        <h2 className="page-section-title"><Download size={17} aria-hidden="true" /> Asset library</h2>
        <div className="page-grid page-grid-2">
          {ASSETS.map((asset) => (
            <a key={asset.href} href={asset.href} target="_blank" rel="noreferrer" className="brand-asset-card">
              <div className="brand-asset-preview">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={asset.href} alt={`${asset.name} preview`} loading="lazy" />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold">{asset.name}</div>
                  <div className="page-small page-muted">{asset.detail}</div>
                </div>
                <ArrowUpRight size={15} aria-hidden="true" />
              </div>
            </a>
          ))}
        </div>
      </section>

      <section className="page-panel">
        <p className="page-small page-muted">
          Use these assets to reference x402 Bazaar in a compatible integration or directory. Do not imply
          endorsement of a separate product or alter the mark. For questions, contact{" "}
          <a className="page-link" href="mailto:sukrutkrdg@gmail.com">sukrutkrdg@gmail.com</a>.
        </p>
      </section>
    </div>
  );
}