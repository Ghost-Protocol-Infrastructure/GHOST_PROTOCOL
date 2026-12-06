import { NextResponse } from "next/server";
import { loadStaticRouteFeedArtifact } from "@/lib/x402-route-feed-artifact";

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const loaded = await loadStaticRouteFeedArtifact();

  return NextResponse.json(
    {
      ok: true,
      source: loaded.source,
      isExpired: loaded.isExpired,
      ageSeconds: loaded.ageSeconds,
      artifact: loaded.artifact,
    },
    {
      status: 200,
      headers: {
        "cache-control": "public, max-age=60, stale-while-revalidate=300",
      },
    },
  );
}
