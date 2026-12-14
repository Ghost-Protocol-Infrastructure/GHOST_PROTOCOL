import { ssrfSafeProbeHttps } from "./ssrf-safe-fetch";
import {
  canonicalizeX402ResourceUrl,
  parseX402ChallengeFromResponse,
} from "./x402-challenge-parser";
import {
  loadStaticRouteFeedArtifact,
  lookupRoutesInStaticFeed,
} from "./x402-route-feed-artifact";
import type {
  GhostRouteFeedEntry,
  LiveX402ProbeAnomalyFlag,
  LiveX402ProbeReport,
} from "./x402-route-feed-types";

export const LIVE_PROBE_RATE_LIMIT_MAX = 20;
export const LIVE_PROBE_RATE_LIMIT_WINDOW_MS = 60_000;
export const LIVE_PROBE_RATE_LIMIT_MAX_KEYS = 1_024;

export type LiveProbeRateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
};

const rateLimitBuckets = new Map<string, number[]>();

const normalizeClientKey = (raw: string): string => {
  const cleaned = raw.trim().toLowerCase().slice(0, 128);
  return cleaned || "anonymous";
};

export const extractLiveProbeClientKey = (headers: Headers): string => {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return normalizeClientKey(first);
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return normalizeClientKey(realIp);
  const cfIp = headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return normalizeClientKey(cfIp);
  return "anonymous";
};

/**
 * Bounded in-memory sliding-window rate limiter (20 probes / 60s / IP, max 1,024 keys).
 */
export const checkLiveProbeRateLimit = (
  clientKey: string,
  nowMs = Date.now(),
): LiveProbeRateLimitResult => {
  const key = normalizeClientKey(clientKey);
  const windowStart = nowMs - LIVE_PROBE_RATE_LIMIT_WINDOW_MS;

  const existing = rateLimitBuckets.get(key) ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= LIVE_PROBE_RATE_LIMIT_MAX) {
    // Refresh insertion order for active throttled key
    rateLimitBuckets.delete(key);
    rateLimitBuckets.set(key, active);

    const oldestTs = active[0] ?? nowMs;
    const resetAtMs = oldestTs + LIVE_PROBE_RATE_LIMIT_WINDOW_MS;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));

    return {
      allowed: false,
      limit: LIVE_PROBE_RATE_LIMIT_MAX,
      remaining: 0,
      resetAtMs,
      retryAfterSeconds,
    };
  }

  // Enforce strict bounded Map cardinality via oldest-entry eviction
  if (!rateLimitBuckets.has(key) && rateLimitBuckets.size >= LIVE_PROBE_RATE_LIMIT_MAX_KEYS) {
    const oldestKey = rateLimitBuckets.keys().next().value;
    if (oldestKey !== undefined) {
      rateLimitBuckets.delete(oldestKey);
    }
  } else if (rateLimitBuckets.has(key)) {
    rateLimitBuckets.delete(key);
  }

  active.push(nowMs);
  rateLimitBuckets.set(key, active);

  const oldestTs = active[0] ?? nowMs;
  return {
    allowed: true,
    limit: LIVE_PROBE_RATE_LIMIT_MAX,
    remaining: Math.max(0, LIVE_PROBE_RATE_LIMIT_MAX - active.length),
    resetAtMs: oldestTs + LIVE_PROBE_RATE_LIMIT_WINDOW_MS,
    retryAfterSeconds: 0,
  };
};

export const getLiveProbeRateLimitCacheSize = (): number => rateLimitBuckets.size;

export const resetLiveProbeRateLimitCache = (): void => {
  rateLimitBuckets.clear();
};

const selectBaselineRoute = (
  matches: GhostRouteFeedEntry[],
  methodAttempted: "GET" | "POST",
): GhostRouteFeedEntry | null => {
  if (matches.length === 0) return null;
  return (
    matches.find((entry) => entry.method.trim().toUpperCase() === methodAttempted) ??
    matches[0] ??
    null
  );
};

export type ExecuteLiveX402ProbeInput = {
  url: string;
  method?: "GET" | "POST";
  probeFn?: typeof ssrfSafeProbeHttps;
  feedLoader?: typeof loadStaticRouteFeedArtifact;
  nowMs?: number;
};

/**
 * Stateless, zero-DB live unauthenticated HTTP 402 handshake prober.
 * Never imports Prisma or signs payments.
 */
export const executeLiveX402Probe = async (
  input: ExecuteLiveX402ProbeInput,
): Promise<LiveX402ProbeReport> => {
  const nowMs = input.nowMs ?? Date.now();
  const probedAt = new Date(nowMs).toISOString();
  const probeFn = input.probeFn ?? ssrfSafeProbeHttps;
  const feedLoader = input.feedLoader ?? loadStaticRouteFeedArtifact;

  const requestedUrl = input.url.trim();
  const canonicalUrl = canonicalizeX402ResourceUrl(requestedUrl);
  const initialMethod: "GET" | "POST" = input.method ?? "GET";

  if (!canonicalUrl) {
    const loadedFeed = await feedLoader();
    return {
      ok: false,
      probeLabel: "Live Unauthenticated HTTP 402 Handshake",
      probedAt,
      requestedUrl,
      canonicalUrl: null,
      methodAttempted: initialMethod,
      retriedWithPost: false,
      httpStatus: null,
      latencyMs: 0,
      errorCode: "INVALID_HTTPS_URL",
      liveOffer: null,
      baseline: {
        feedSequence: loadedFeed.artifact.payload.sequence,
        feedIssuedAt: loadedFeed.artifact.payload.issuedAt,
        feedIsExpired: loadedFeed.isExpired,
        indexed: false,
        route: null,
      },
      comparison: {
        payToMatchesBaseline: null,
        livePriceDriftVsMedianBps: null,
        anomalyFlags: ["UNINDEXED_ROUTE"],
      },
    };
  }

  let methodAttempted: "GET" | "POST" = initialMethod;
  let retriedWithPost = false;

  const [loadedFeed, firstProbe] = await Promise.all([
    feedLoader(),
    probeFn({
      url: canonicalUrl,
      method: initialMethod,
      timeoutMs: 5_000,
      maxBytes: 64 * 1024,
      acceptHeader: "application/json",
    }),
  ]);

  let finalProbe = firstProbe;
  if (
    !input.method &&
    firstProbe.ok &&
    (firstProbe.statusCode === 405 || firstProbe.statusCode === 404)
  ) {
    retriedWithPost = true;
    methodAttempted = "POST";
    finalProbe = await probeFn({
      url: canonicalUrl,
      method: "POST",
      timeoutMs: 5_000,
      maxBytes: 64 * 1024,
      acceptHeader: "application/json",
    });
  }

  const lookup = lookupRoutesInStaticFeed({
    artifact: loadedFeed.artifact,
    byUrl: loadedFeed.byUrl,
    routeOrQuery: canonicalUrl,
  });
  const baselineRoute = selectBaselineRoute(lookup.matches, methodAttempted);

  const anomalyFlags: LiveX402ProbeAnomalyFlag[] = [];
  if (!baselineRoute) {
    anomalyFlags.push("UNINDEXED_ROUTE");
  } else {
    const cooldownUntilMs = baselineRoute.payToCooldownUntil
      ? Date.parse(baselineRoute.payToCooldownUntil)
      : NaN;
    if (
      baselineRoute.payToStatus === "ROTATED" ||
      (Number.isFinite(cooldownUntilMs) && cooldownUntilMs > nowMs)
    ) {
      anomalyFlags.push("ROUTE_IN_PAYEE_COOLDOWN");
    }
  }

  if (!finalProbe.ok) {
    return {
      ok: false,
      probeLabel: "Live Unauthenticated HTTP 402 Handshake",
      probedAt,
      requestedUrl,
      canonicalUrl,
      methodAttempted,
      retriedWithPost,
      httpStatus: null,
      latencyMs: finalProbe.latencyMs,
      errorCode: finalProbe.errorCode,
      liveOffer: null,
      baseline: {
        feedSequence: loadedFeed.artifact.payload.sequence,
        feedIssuedAt: loadedFeed.artifact.payload.issuedAt,
        feedIsExpired: loadedFeed.isExpired,
        indexed: Boolean(baselineRoute),
        route: baselineRoute,
      },
      comparison: {
        payToMatchesBaseline: null,
        livePriceDriftVsMedianBps: null,
        anomalyFlags,
      },
    };
  }

  const parsed = parseX402ChallengeFromResponse({
    canonicalUrl,
    method: methodAttempted,
    statusCode: finalProbe.statusCode,
    headers: finalProbe.headers,
    bodyText: finalProbe.bodyText,
  });

  if (!parsed.ok) {
    return {
      ok: false,
      probeLabel: "Live Unauthenticated HTTP 402 Handshake",
      probedAt,
      requestedUrl,
      canonicalUrl,
      methodAttempted,
      retriedWithPost,
      httpStatus: finalProbe.statusCode,
      latencyMs: finalProbe.latencyMs,
      errorCode: parsed.errorCode,
      liveOffer: null,
      baseline: {
        feedSequence: loadedFeed.artifact.payload.sequence,
        feedIssuedAt: loadedFeed.artifact.payload.issuedAt,
        feedIsExpired: loadedFeed.isExpired,
        indexed: Boolean(baselineRoute),
        route: baselineRoute,
      },
      comparison: {
        payToMatchesBaseline: null,
        livePriceDriftVsMedianBps: null,
        anomalyFlags,
      },
    };
  }

  const offer = parsed.primaryOffer;
  let payToMatchesBaseline: boolean | null = null;
  let livePriceDriftVsMedianBps: number | null = null;

  if (baselineRoute) {
    if (baselineRoute.currentPayTo) {
      const matches = baselineRoute.currentPayTo.toLowerCase() === offer.payTo.toLowerCase();
      payToMatchesBaseline = matches;
      if (!matches) {
        anomalyFlags.push("PAYEE_MISMATCH_VS_BASELINE");
      }
    }

    const medianStr = baselineRoute.median7dPriceAtomic;
    if (medianStr && /^\d+$/.test(medianStr)) {
      const medianBig = BigInt(medianStr);
      const liveBig = BigInt(offer.priceAtomic);
      if (medianBig > 0n) {
        const diffBps = Number(((liveBig - medianBig) * 10_000n) / medianBig);
        livePriceDriftVsMedianBps = Math.max(-10_000, Math.min(1_000_000, Math.trunc(diffBps)));
        if (liveBig > medianBig * 5n) {
          anomalyFlags.push("LIVE_PRICE_SPIKE_VS_7D_MEDIAN");
        }
      }
    }
  }

  return {
    ok: true,
    probeLabel: "Live Unauthenticated HTTP 402 Handshake",
    probedAt,
    requestedUrl,
    canonicalUrl,
    methodAttempted,
    retriedWithPost,
    httpStatus: finalProbe.statusCode,
    latencyMs: finalProbe.latencyMs,
    errorCode: null,
    liveOffer: {
      x402Version: offer.x402Version,
      scheme: offer.scheme,
      chainId: offer.chainId,
      networkLabel: offer.networkLabel,
      asset: offer.asset,
      assetAddress: offer.assetAddress,
      payTo: offer.payTo,
      priceAtomic: offer.priceAtomic,
      maxTimeoutSeconds: offer.maxTimeoutSeconds,
      challengeDigest: offer.challengeDigest,
      description: offer.description,
    },
    baseline: {
      feedSequence: loadedFeed.artifact.payload.sequence,
      feedIssuedAt: loadedFeed.artifact.payload.issuedAt,
      feedIsExpired: loadedFeed.isExpired,
      indexed: Boolean(baselineRoute),
      route: baselineRoute,
    },
    comparison: {
      payToMatchesBaseline,
      livePriceDriftVsMedianBps,
      anomalyFlags,
    },
  };
};
