import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: [
          "/",
          "/radar",
          "/inspector",
          "/guides/",
          "/llms.txt",
          "/openapi.json",
          "/.well-known/",
          "/api/trust/feed",
          "/api/mcp/read-only",
        ],
        disallow: ["/api/admin/", "/api/gate/", "/api/agents"],
      },
    ],
    sitemap: "https://www.ghostprotocol.cc/sitemap.xml",
    host: "https://www.ghostprotocol.cc",
  };
}
