import { NextRequest, NextResponse } from "next/server";
import {
  loadStaticRouteFeedArtifact,
  lookupRoutesInStaticFeed,
} from "@/lib/x402-route-feed-artifact";

export const runtime = "nodejs";

const MAX_LOOKUP_QUERY_LEN = 512;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const rawRoute =
    request.nextUrl.searchParams.get("route") ??
    request.nextUrl.searchParams.get("q") ??
    "";
  const trimmed = rawRoute.trim().slice(0, MAX_LOOKUP_QUERY_LEN);

  if (!trimmed) {
    return NextResponse.json(
      {
        ok: false,
        code: 400,
        errorCode: "MISSING_ROUTE_QUERY",
        error: "Provide ?route=<https-url> or ?q=<search-term>.",
      },
      {
        status: 400,
        headers: { "cache-control": "no-store" },
      },
    );
  }

  // Strictly reads pre-signed static feed artifact; ZERO Prisma/Neon queries even on misses.
  const loaded = await loadStaticRouteFeedArtifact();
  const result = lookupRoutesInStaticFeed({
    artifact: loaded.artifact,
    byUrl: loaded.byUrl,
    routeOrQuery: trimmed,
  });

  return NextResponse.json(
    {
      ok: true,
      feedSequence: loaded.artifact.payload.sequence,
      feedIssuedAt: loaded.artifact.payload.issuedAt,
      feedExpiresAt: loaded.artifact.payload.expiresAt,
      feedIsExpired: loaded.isExpired,
      feedAgeSeconds: loaded.ageSeconds,
      exactCanonicalUrl: result.exactCanonicalUrl,
      matchCount: result.matches.length,
      matches: result.matches,
    },
    {
      status: 200,
      headers: {
        "cache-control": "public, max-age=60, stale-while-revalidate=300",
      },
    },
  );
}
