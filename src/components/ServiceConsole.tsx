"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Providers } from "@/app/app/providers";
import type { ServiceMeta } from "./service-types";

const ServiceCard = dynamic(() => import("./Marketplace").then((mod) => mod.ServiceCard), {
  ssr: false,
  loading: () => <div className="service-console-loading">Loading payment console…</div>,
});

export default function ServiceConsole({
  serviceId,
  onClose,
}: {
  serviceId: string;
  onClose: () => void;
}) {
  const [service, setService] = useState<ServiceMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setService(null);
    setError(null);
    fetch(`/api/service-meta/${encodeURIComponent(serviceId)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Request failed (${response.status})`);
        return response.json();
      })
      .then((data: ServiceMeta) => {
        if (active) setService(data);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load service");
      });
    return () => {
      active = false;
    };
  }, [serviceId, attempt]);

  if (error) {
    return (
      <div className="service-console-loading">
        <p>{error}</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAttempt((value) => value + 1)}>
          Retry
        </button>
      </div>
    );
  }

  if (!service) {
    return <div className="service-console-loading">Loading secure console…</div>;
  }

  return (
    <Providers>
      <ServiceCard service={service} onClose={onClose} />
    </Providers>
  );
}