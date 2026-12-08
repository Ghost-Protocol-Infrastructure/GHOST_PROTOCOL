import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    {
      url: "https://ghostprotocol.cc",
      lastModified: now,
      changeFrequency: "hourly",
      priority: 1.0,
    },
    {
      url: "https://ghostprotocol.cc/rank",
      lastModified: now,
      changeFrequency: "hourly",
      priority: 0.95,
    },
    {
      url: "https://ghostprotocol.cc/dashboard",
      lastModified: now,
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: "https://ghostprotocol.cc/guides/x402-agent-payment-security",
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: "https://ghostprotocol.cc/terms",
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.3,
    },
    {
      url: "https://ghostprotocol.cc/privacy",
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.3,
    },
  ];
}
