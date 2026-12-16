"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";
import { Check } from "lucide-react";

function PulsePlaceholder() {
  return (
    <div className="pulse-card" aria-hidden="true">
      <div className="pulse-head">
        <span>NETWORK PULSE</span>
        <span className="demo-tag">Illustrative · demo</span>
      </div>
      <div className="pulse-placeholder-body" />
      <div className="pulse-foot">
        <div><b>1,284</b><span>calls · demo</span></div>
        <div><b>$0.03</b><span>USDC per call</span></div>
        <div><b className="pulse-verdict"><Check size={12} aria-hidden="true" /> SAFE</b><span>ed25519 signed</span></div>
      </div>
    </div>
  );
}

export function LazyNetworkPulse() {
  const ref = useRef<HTMLDivElement>(null);
  const [Pulse, setPulse] = useState<ComponentType | null>(null);

  useEffect(() => {
    let cancelled = false;
    let cancelIdle: (() => void) | undefined;

    const load = () => {
      const run = () => {
        import("./ui/NetworkPulse")
          .then((module) => {
            if (!cancelled) setPulse(() => module.NetworkPulse);
          })
          .catch(() => {
            // Keep the static placeholder if the decorative chunk cannot load.
          });
      };
      if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback(run, { timeout: 1500 });
        cancelIdle = () => window.cancelIdleCallback(id);
      } else {
        const id = window.setTimeout(run, 150);
        cancelIdle = () => window.clearTimeout(id);
      }
    };

    if (typeof IntersectionObserver !== "function") {
      load();
      return () => {
        cancelled = true;
        cancelIdle?.();
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        load();
        observer.disconnect();
      },
      { rootMargin: "200px" },
    );

    if (ref.current) observer.observe(ref.current);
    return () => {
      cancelled = true;
      observer.disconnect();
      cancelIdle?.();
    };
  }, []);

  return <div ref={ref}>{Pulse ? <Pulse /> : <PulsePlaceholder />}</div>;
}