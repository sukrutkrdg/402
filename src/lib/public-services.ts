import "server-only";

import { SERVICES } from "@/lib/services";
import { tagsFor } from "@/lib/tags";
import type { ServiceMeta, ServiceSummary } from "@/components/service-types";

export function getPublicServices(): ServiceMeta[] {
  return SERVICES.filter((service) => !service.hidden).map((service) => ({
    id: service.id,
    name: service.name,
    tagline: service.tagline,
    description: service.description,
    price: service.price,
    icon: service.icon,
    category: service.category,
    params: service.params,
    tags: tagsFor(service),
    noFreeTier: Boolean(service.noFreeTier || service.category === "AI"),
  }));
}

export function getPublicServiceSummaries(): ServiceSummary[] {
  return getPublicServices().map(({ id, name, tagline, description, price, category, tags }) => ({
    id,
    name,
    tagline,
    description,
    price,
    category,
    tags,
  }));
}