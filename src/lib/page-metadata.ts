import type { Metadata } from "next";
import { getSiteUrl } from "./config";

export function pageMetadata({
  path,
  title,
  description,
  image = "/brand/thumbnail",
}: {
  path: string;
  title: string;
  description: string;
  image?: string;
}): Metadata {
  const site = getSiteUrl();
  const url = path === "/" ? site : `${site}${path}`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      siteName: "x402 Bazaar",
      url,
      title,
      description,
      images: [{ url: image }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}