import type { MetadataRoute } from "next";
import { snapshot } from "@/lib/data";

export const dynamic = "force-static";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://signalkiln.vercel.app";

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date(snapshot.generatedAt);
  const pages: MetadataRoute.Sitemap = ["/", "/demo", "/results", "/docs"].map((path) => ({
    url: `${SITE_URL}${path === "/" ? "" : path}`,
    lastModified,
  }));
  const items: MetadataRoute.Sitemap = snapshot.records.map((record) => ({
    url: `${SITE_URL}/demo/${record.number}`,
    lastModified: new Date(record.updatedAt),
  }));
  return [...pages, ...items];
}
