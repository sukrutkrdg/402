import ServiceCatalog from "@/components/ServiceCatalog";
import { getPublicServiceSummaries } from "@/lib/public-services";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/services",
  title: "Service catalog",
  description: "Browse every pay-per-call API on x402 Bazaar. Search by protocol, category or capability, then open a service console to call it.",
});

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export default async function ServicesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; category?: string | string[] }>;
}) {
  const params = await searchParams;
  const services = getPublicServiceSummaries();

  return (
    <div className="services-page">
      <header className="services-hero">
        <div className="section-eyebrow">Service catalog</div>
        <h1>Every service. Pay per call.</h1>
        <p>
          {services.length} callable APIs across safety, onchain intelligence, markets, business and AI.
          Pay per request in USDC through x402 on Base or Solana, or through MPP on Tempo. Or open a service to try its free tier.
        </p>
      </header>
      <ServiceCatalog
        mode="all"
        services={services}
        initialQuery={first(params.q)}
        initialCategory={first(params.category) || "all"}
      />
    </div>
  );
}