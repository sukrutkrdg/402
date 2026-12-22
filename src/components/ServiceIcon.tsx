import {
  Activity,
  BadgeCheck,
  Binary,
  Blocks,
  Bot,
  BrainCircuit,
  Braces,
  ChartNoAxesColumnIncreasing,
  CircleDollarSign,
  Code2,
  Coins,
  Database,
  Dices,
  Eye,
  FileCheck2,
  FileCode2,
  Gamepad2,
  Globe,
  KeyRound,
  Landmark,
  Layers3,
  Link2,
  LockKeyhole,
  Network,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Wallet,
  WalletCards,
  Wrench,
  type LucideIcon,
} from "lucide-react";

const VARIANTS: Record<string, LucideIcon[]> = {
  B20: [ShieldAlert, LockKeyhole, Eye, FileCheck2, Coins, Landmark, BadgeCheck, WalletCards],
  NEAR: [Network, Blocks, Coins, Link2, ShieldCheck],
  Solana: [CircleDollarSign, Activity, Coins, Network],
  Arbitrum: [Layers3, Blocks, Link2, Database],
  Ethereum: [Layers3, Blocks, Link2, Database],
  Optimism: [Layers3, Blocks, Link2, Database],
  "BNB Chain": [Layers3, Blocks, Link2, Database],
  Polygon: [Layers3, Blocks, Link2, Database],
  Avalanche: [Layers3, Blocks, Link2, Database],
  Linea: [Layers3, Blocks, Link2, Database],
  Unichain: [Layers3, Blocks, Link2, Database],
  Sonic: [Layers3, Blocks, Link2, Database],
  Scroll: [Layers3, Blocks, Link2, Database],
  Berachain: [Layers3, Blocks, Link2, Database],
  "World Chain": [Layers3, Blocks, Link2, Database],
  Robinhood: [Landmark, ShieldCheck, Coins],
  Web: [Globe, FileCode2, Link2],
  Files: [FileCode2, FileCheck2, Database],
  Compliance: [ShieldCheck, Scale, BadgeCheck],
  Business: [Landmark, ChartNoAxesColumnIncreasing, Coins],
  AI: [Sparkles, Bot, BrainCircuit],
  Onchain: [Activity, Blocks, Link2, Database, Binary],
  Accounts: [Wallet, WalletCards, KeyRound],
  Lending: [Coins, Landmark, ChartNoAxesColumnIncreasing],
  Markets: [ChartNoAxesColumnIncreasing, TrendingUp, CircleDollarSign],
  Data: [Database, Binary, ChartNoAxesColumnIncreasing],
  Utility: [Code2, Wrench, Braces],
  Fun: [Sparkles, Gamepad2, Dices],
};

function indexFor(value: string, length: number) {
  let hash = 0;
  for (let index = 0; index < value.length; index++) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash % length;
}

export function ServiceIcon({
  category,
  id,
  size = 18,
}: {
  category: string;
  id?: string;
  size?: number;
}) {
  const variants = VARIANTS[category] ?? [Code2];
  const Icon = variants[indexFor(id ?? category, variants.length)];
  return <Icon size={size} aria-hidden="true" />;
}