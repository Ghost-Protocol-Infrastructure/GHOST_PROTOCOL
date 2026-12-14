import { NextRequest, NextResponse } from "next/server";
import { renderGhostRadarBadgeSvg } from "@/lib/x402-badge-svg";
import {
  loadStaticRouteFeedArtifact,
  lookupRoutesInStaticFeed,
} from "@/lib/x402-route-feed-artifact";
import type { GhostRouteFeedEntry } from "@/lib/x402-route-feed-types";

export const runtime = "nodejs";

const MAX_ROUTE_QUERY_LEN = 512;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const rawRoute = (
    request.nextUrl.searchParams.get("route") ??
    request.nextUrl.searchParams.get("url") ??
    ""
  )
    .trim()
    .slice(0, MAX_ROUTE_QUERY_LEN);

  const rawMethod = request.nextUrl.searchParams.get("method")?.trim().toUpperCase() || "";

  let matchedEntry: GhostRouteFeedEntry | null = null;
  let feedIsExpired = false;

  if (rawRoute) {
    const loaded = await loadStaticRouteFeedArtifact();
    feedIsExpired = loaded.isExpired;

    const byRouteKey = loaded.artifact.payload.routes.find((r) => r.routeKey === rawRoute) ?? null;
    if (byRouteKey) {
      matchedEntry = byRouteKey;
    } else {
      const lookup = lookupRoutesInStaticFeed({
        artifact: loaded.artifact,
        byUrl: loaded.byUrl,
        routeOrQuery: rawRoute,
      });
      if (lookup.exactCanonicalUrl && lookup.matches.length > 0) {
        matchedEntry =
          (rawMethod
            ? lookup.matches.find((r) => r.method.toUpperCase() === rawMethod)
            : undefined) ??
          lookup.matches[0] ??
          null;
      }
    }
  }

  const svg = renderGhostRadarBadgeSvg({
    entry: matchedEntry,
    feedIsExpired,
  });

  return new NextResponse(svg, {
    status: 200,
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
