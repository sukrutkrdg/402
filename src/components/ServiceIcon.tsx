import {
  Activity,
  ChartNoAxesColumnIncreasing,
  CircleDollarSign,
  Code2,
  Coins,
  Database,
  FileCode2,
  Globe,
  Landmark,
  Layers3,
  Network,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  B20: ShieldAlert,
  NEAR: Network,
  Solana: CircleDollarSign,
  Arbitrum: Layers3,
  Robinhood: Landmark,
  Web: Globe,
  Files: FileCode2,
  Compliance: ShieldCheck,
  Business: Landmark,
  AI: Sparkles,
  Onchain: Activity,
  Accounts: Wallet,
  Lending: Coins,
  Markets: ChartNoAxesColumnIncreasing,
  Data: Database,
  Utility: Code2,
  Fun: Sparkles,
};

export function ServiceIcon({ category, size = 18 }: { category: string; size?: number }) {
  const Icon = ICONS[category] ?? Code2;
  return <Icon size={size} aria-hidden="true" />;
}