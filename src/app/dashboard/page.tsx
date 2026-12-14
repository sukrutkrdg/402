import Dashboard from "@/components/Dashboard";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/dashboard",
  title: "Attribution — x402 Bazaar",
  description:
    "Inspect x402 Bazaar payment attribution: look up a transaction hash to see its app and client Builder Codes, and browse recent settled payments.",
});

export default function DashboardPage() {
  return <Dashboard />;
}
