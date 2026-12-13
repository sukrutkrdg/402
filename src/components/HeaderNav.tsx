"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Bot,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  Code2,
  FlaskConical,
  Gauge,
  Layers3,
  Menu,
  Network,
  Radar,
  Repeat2,
  Search,
  ShieldCheck,
  Store,
  Terminal,
  Ticket,
  Trophy,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";
import ThemeToggle from "./ThemeToggle";
import { CTA_LINK, NAV_GROUPS } from "./nav-links";

const ICONS: Record<string, LucideIcon> = {
  "/": Store,
  "/app": ShieldCheck,
  "/stocks": ChartNoAxesColumnIncreasing,
  "/swap": Repeat2,
  "/near": Network,
  "/agents": Bot,
  "/credits": Ticket,
  "/fleet": Layers3,
  "/workflows": Workflow,
  "/playground": FlaskConical,
  "/terminal": Terminal,
  "/dashboard": Gauge,
  "/leaderboard": Trophy,
  "/radar": Radar,
  "/scout": Search,
  "/status": Activity,
  "https://docs.cdp.coinbase.com/x402/core-concepts/builder-codes": BookOpen,
};

function iconFor(href: string): LucideIcon {
  return ICONS[href] ?? Code2;
}

export default function HeaderNav() {
  const pathname = usePathname();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpenMenu(null);
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (navRef.current && !navRef.current.contains(event.target as Node)) setOpenMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenMenu(null);
        setMobileOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    document.body.style.overflow = mobileOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileOpen]);

  const isActive = (href: string) => pathname === href;
  const groupActive = (links: { href: string }[]) => links.some((link) => isActive(link.href));

  return (
    <div ref={navRef} className="flex items-center gap-1.5 sm:gap-2">
      <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary">
        {NAV_GROUPS.map((group) => {
          const open = openMenu === group.id;
          const active = groupActive(group.links);
          return (
            <div key={group.id} className="relative">
              <button
                type="button"
                className={`nav-trigger ${active || open ? "is-active" : ""}`}
                aria-expanded={open}
                aria-haspopup="true"
                onClick={() => setOpenMenu(open ? null : group.id)}
              >
                {group.label}
                <ChevronDown size={13} className={open ? "rotate-180" : ""} aria-hidden="true" />
              </button>
              {open && (
                <div className="nav-popover">
                  {group.links.map((item) => {
                    const Icon = iconFor(item.href);
                    const className = `nav-popover-link ${isActive(item.href) ? "is-active" : ""}`;
                    return item.external ? (
                      <a key={item.href} href={item.href} target="_blank" rel="noreferrer" className={className}>
                        <Icon size={15} aria-hidden="true" />
                        <span>{item.label}</span>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <Link key={item.href} href={item.href} className={className}>
                        <Icon size={15} aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <Link href={CTA_LINK.href} className="btn btn-primary btn-sm hidden sm:inline-flex">
        <Search size={14} aria-hidden="true" />
        {CTA_LINK.label}
      </Link>
      <ThemeToggle />
      <button
        type="button"
        onClick={() => setMobileOpen((value) => !value)}
        className="icon-button lg:hidden"
        aria-label="Toggle navigation menu"
        aria-expanded={mobileOpen}
      >
        {mobileOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
      </button>

      {mobileOpen && (
        <div className="mobile-nav lg:hidden">
          <button type="button" className="mobile-nav-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />
          <div className="mobile-nav-panel">
            <Link href={CTA_LINK.href} onClick={() => setMobileOpen(false)} className="btn btn-primary w-full">
              <Search size={15} aria-hidden="true" />
              {CTA_LINK.label}
            </Link>
            {NAV_GROUPS.map((group) => (
              <section key={group.id}>
                <h2>{group.label}</h2>
                <div className="mobile-nav-grid">
                  {group.links.map((item) => {
                    const Icon = iconFor(item.href);
                    const className = `mobile-nav-link ${isActive(item.href) ? "is-active" : ""}`;
                    return item.external ? (
                      <a key={item.href} href={item.href} target="_blank" rel="noreferrer" className={className}>
                        <Icon size={15} aria-hidden="true" />
                        <span>{item.label}</span>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <Link key={item.href} href={item.href} onClick={() => setMobileOpen(false)} className={className}>
                        <Icon size={15} aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}