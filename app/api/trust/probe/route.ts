import { NextRequest, NextResponse } from "next/server";
import { canonicalizeX402ResourceUrl } from "@/lib/x402-challenge-parser";
import {
  checkLiveProbeRateLimit,
  executeLiveX402Probe,
  extractLiveProbeClientKey,
} from "@/lib/x402-live-probe";

export const runtime = "nodejs";

const MAX_PROBE_URL_LEN = 2048;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const rawUrl = (
    request.nextUrl.searchParams.get("url") ??
    request.nextUrl.searchParams.get("route") ??
    ""
  )
    .trim()
    .slice(0, MAX_PROBE_URL_LEN);

  if (!rawUrl) {
    return NextResponse.json(
      {
        ok: false,
        code: 400,
        errorCode: "MISSING_URL",
        error: "Provide ?url=<https-url> and optional &method=GET|POST.",
      },
      {
        status: 400,
        headers: { "cache-control": "no-store" },
      },
    );
  }

  const canonicalUrl = canonicalizeX402ResourceUrl(rawUrl);
  if (!canonicalUrl) {
    return NextResponse.json(
      {
        ok: false,
        code: 400,
        errorCode: "INVALID_HTTPS_URL",
        error:
          "Only public HTTPS port-443 URLs without embedded credentials are eligible for live x402 handshake probing.",
      },
      {
        status: 400,
        headers: { "cache-control": "no-store" },
      },
    );
  }

  const rawMethod = request.nextUrl.searchParams.get("method")?.trim().toUpperCase() || "";
  let method: "GET" | "POST" | undefined;
  if (rawMethod) {
    if (rawMethod !== "GET" && rawMethod !== "POST") {
      return NextResponse.json(
        {
          ok: false,
          code: 400,
          errorCode: "INVALID_METHOD",
          error: "Optional method parameter must be GET or POST.",
        },
        {
          status: 400,
          headers: { "cache-control": "no-store" },
        },
      );
    }
    method = rawMethod;
  }

  const clientKey = extractLiveProbeClientKey(request.headers);
  const rateLimit = checkLiveProbeRateLimit(clientKey);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        ok: false,
        code: 429,
        errorCode: "RATE_LIMIT_EXCEEDED",
        error: `Live probe rate limit exceeded (${rateLimit.limit} probes per 60s). Retry in ${rateLimit.retryAfterSeconds}s.`,
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          "cache-control": "no-store",
          "retry-after": String(rateLimit.retryAfterSeconds),
          "x-ratelimit-limit": String(rateLimit.limit),
          "x-ratelimit-remaining": "0",
        },
      },
    );
  }

  const report = await executeLiveX402Probe({
    url: canonicalUrl,
    method,
  });

  return NextResponse.json(report, {
    status: 200,
    headers: {
      "cache-control": "no-store",
      "x-ratelimit-limit": String(rateLimit.limit),
      "x-ratelimit-remaining": String(rateLimit.remaining),
    },
  });
}
