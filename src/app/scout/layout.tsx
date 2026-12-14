import type { Metadata } from "next";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata: Metadata = pageMetadata({
  path: "/scout",
  title: "Service Scout — x402 Bazaar",
  description:
    "Describe what your agent needs in plain language and let the semantic resolver find the right pay-per-call endpoint, with a ready-to-run x402 settlement snippet.",
});

export default function ScoutLayout({ children }: { children: React.ReactNode }) {
  return children;
}