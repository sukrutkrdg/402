import Link from "next/link";
import { Container } from "./Container";
import HeaderNav from "../HeaderNav";

export function SiteHeader() {
  return (
    <header className="site-header">
      <Container className="site-header-inner">
        <Link href="/" className="brand-link" aria-label="x402 Bazaar home">
          <span className="brand-mark">402</span>
          <span className="brand-copy">
            <strong>x402 Bazaar</strong>
            <small>Base · Arbitrum · NEAR · Solana</small>
          </span>
        </Link>
        <HeaderNav />
      </Container>
    </header>
  );
}