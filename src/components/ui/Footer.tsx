import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Container } from "./Container";
import { FOOTER_LINKS } from "../nav-links";
import { NETWORK_LABEL } from "../network-labels";

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <Container>
        <div className="footer-grid">
          <div className="footer-brand">
            <Link href="/" className="brand-link">
              <span className="brand-mark">402</span>
              <span className="brand-copy"><strong>x402 Bazaar</strong><small>Agent API network</small></span>
            </Link>
            <p>Pay-per-call APIs for agents. USDC settlement over x402 with onchain attribution.</p>
            <a className="footer-badge" href="https://agentcharts.xyz/sellers/402.com.tr/" target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="https://agentcharts.xyz/badges/402.com.tr/compact-dark.svg" height={40} loading="lazy" alt="402.com.tr on Agent Charts" />
            </a>
          </div>
          {FOOTER_LINKS.map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              <nav aria-label={group.title}>
                {group.links.map((link) =>
                  link.external ? (
                    <a key={link.href} href={link.href} target="_blank" rel="noreferrer">
                      {link.label}<ArrowUpRight size={11} aria-hidden="true" />
                    </a>
                  ) : (
                    <Link key={link.href} href={link.href}>{link.label}</Link>
                  ),
                )}
              </nav>
            </div>
          ))}
        </div>
        <div className="footer-bottom">
          <span>
            Built with x402 v2 + Base Builder Codes.{" "}
            <a href="mailto:sukrutkrdg@gmail.com">Contact</a>
            {" · "}
            <a href="https://t.me/Bazaar402_bot" target="_blank" rel="noreferrer">Telegram bot</a>
            {" · "}
            <a href="https://t.me/x402scout" target="_blank" rel="noreferrer">Token radar</a>
          </span>
          <span>{NETWORK_LABEL}</span>
        </div>
      </Container>
    </footer>
  );
}