import type { Metadata } from "next";
import { Container } from "@/components/ui/Container";
import { DesignSystemClient } from "./DesignSystemClient";

export const metadata: Metadata = {
  title: "Design system",
  robots: { index: false, follow: false },
};

export default function DesignSystemPage() {
  return (
    <Container className="py-10">
      <div className="design-system-intro">
        <div className="section-eyebrow">Signal / Internal</div>
        <h1>One protocol. A clear signal.</h1>
        <p>The living interface foundation for 402: quiet surfaces, verifiable payment steps and verdicts that keep their meaning. This page is not part of the public navigation or sitemap.</p>
      </div>
      <DesignSystemClient />
    </Container>
  );
}