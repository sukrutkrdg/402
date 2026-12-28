"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  "/partners": ShieldCheck,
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
  const toggleRef = useRef<HTMLButtonElement>(null);
  const mobilePanelRef = useRef<HTMLDivElement>(null);
  const wasMobileOpen = useRef(false);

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
      if (event.key === "Tab" && mobileOpen && mobilePanelRef.current) {
        const items = [...mobilePanelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((item) => item.getClientRects().length > 0);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileOpen]);

  useEffect(() => {
    document.body.style.overflow = mobileOpen ? "hidden" : "";
    if (mobileOpen) {
      wasMobileOpen.current = true;
      const panel = mobilePanelRef.current;
      const first = panel?.querySelector<HTMLElement>('a[href], button:not([disabled])');
      first?.focus();
    } else if (wasMobileOpen.current) {
      wasMobileOpen.current = false;
      toggleRef.current?.focus();
    }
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
        ref={toggleRef}
        type="button"
        onClick={() => setMobileOpen((value) => !value)}
        className="icon-button lg:hidden"
        aria-label="Toggle navigation menu"
        aria-expanded={mobileOpen}
        aria-controls="mobile-navigation"
      >
        {mobileOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
      </button>

      {mobileOpen && createPortal(
        <div className="mobile-nav lg:hidden" id="mobile-navigation">
          <div className="mobile-nav-backdrop" aria-hidden="true" onClick={() => setMobileOpen(false)} />
          <div
            className="mobile-nav-panel"
            ref={mobilePanelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
          >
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
                      <a key={item.href} href={item.href} target="_blank" rel="noreferrer" className={className} onClick={() => setMobileOpen(false)}>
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
        </div>,
        document.body,
      )}
    </div>
  );
}