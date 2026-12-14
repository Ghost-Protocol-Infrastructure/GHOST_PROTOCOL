import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { canonicalizeX402ResourceUrl } from "./x402-challenge-parser";
import { verifyCanonicalPayloadSignature } from "./x402-feed-signing";
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_USDC_ADDRESS,
  GHOST_PREFLIGHT_VERDICT_SCHEMA_VERSION,
  GHOST_ROUTE_FEED_SCHEMA_VERSION,
  type ChallengeEvaluationInput,
  type GhostPreflightVerdictPayload,
  type GhostRouteFeedArtifact,
  type GhostRouteFeedEntry,
  type PreflightDecision,
  type PreflightReasonCode,
} from "./x402-route-feed-types";
import { ssrfSafeProbeHttps } from "./ssrf-safe-fetch";

export const STATIC_FEED_RELATIVE_PATH = "public/feeds/ghost-route-feed-v1.json";
const REMOTE_FEED_TTL_MS = 60_000;
const MAX_OBSERVATION_STALE_MS = 36 * 60 * 60 * 1000; // 36 hours (matches FEED_VALIDITY_SECONDS across GitHub Actions public cron jitter)

type CachedStaticFeed = {
  artifact: GhostRouteFeedArtifact;
  byUrl: Map<string, GhostRouteFeedEntry[]>;
  loadedAtMs: number;
  highestSequenceSeen: number;
  source: "remote_static" | "bundled_static" | "empty_bootstrap";
};

let feedMemoryCache: CachedStaticFeed | null = null;

const indexEntriesByUrl = (routes: GhostRouteFeedEntry[]): Map<string, GhostRouteFeedEntry[]> => {
  const map = new Map<string, GhostRouteFeedEntry[]>();
  for (const entry of routes) {
    const key = entry.canonicalUrl.toLowerCase();
    const bucket = map.get(key);
    if (bucket) bucket.push(entry);
    else map.set(key, [entry]);
  }
  return map;
};

const isValidArtifactShape = (raw: unknown): raw is GhostRouteFeedArtifact => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (!rec.payload || typeof rec.payload !== "object" || Array.isArray(rec.payload)) return false;
  if (!rec.verification || typeof rec.verification !== "object" || Array.isArray(rec.verification)) return false;
  const payload = rec.payload as Record<string, unknown>;
  const ver = rec.verification as Record<string, unknown>;
  return (
    payload.schemaVersion === GHOST_ROUTE_FEED_SCHEMA_VERSION &&
    typeof payload.issuerAddress === "string" &&
    typeof payload.sequence === "number" &&
    typeof payload.issuedAt === "string" &&
    typeof payload.expiresAt === "string" &&
    Array.isArray(payload.routes) &&
    typeof ver.artifactHash === "string" &&
    typeof ver.signature === "string"
  );
};

const verifyLoadedArtifact = async (
  candidate: GhostRouteFeedArtifact,
  minSequence = 0,
): Promise<boolean> => {
  if (candidate.payload.sequence < minSequence) return false;
  const pinnedIssuer = process.env.GHOST_TRUST_ISSUER_ADDRESS?.trim() || null;
  // Allow bootstrap unsigned placeholder when sequence === 0 and signature is placeholder zeros
  if (
    candidate.payload.sequence === 0 &&
    candidate.verification.signature === `0x${"0".repeat(130)}`
  ) {
    return !pinnedIssuer;
  }

  return verifyCanonicalPayloadSignature({
    payload: candidate.payload as unknown as Record<string, unknown>,
    artifactHash: candidate.verification.artifactHash,
    signature: candidate.verification.signature,
    expectedIssuerAddress: pinnedIssuer,
    payloadIssuerAddress: candidate.payload.issuerAddress,
  });
};

const buildEmptyBootstrapArtifact = (): GhostRouteFeedArtifact => {
  const epochIso = new Date(0).toISOString();
  return {
    payload: {
      schemaVersion: GHOST_ROUTE_FEED_SCHEMA_VERSION,
      issuerAddress: "0x0000000000000000000000000000000000000000",
      keyId: "bootstrap-uninitialized",
      sequence: 0,
      issuedAt: epochIso,
      expiresAt: epochIso,
      chainId: BASE_MAINNET_CHAIN_ID,
      totalRoutes: 0,
      liveObservedRoutes: 0,
      payeeRotatedRoutes: 0,
      priceSpikeRoutes: 0,
      routes: [],
    },
    verification: {
      hashAlgorithm: "keccak256",
      signatureScheme: "eip191",
      artifactHash: `0x${"0".repeat(64)}`,
      signature: `0x${"0".repeat(130)}`,
    },
  };
};

const readBundledStaticArtifact = async (): Promise<GhostRouteFeedArtifact | null> => {
  const fullPath = path.join(process.cwd(), STATIC_FEED_RELATIVE_PATH);
  if (!existsSync(fullPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(fullPath, "utf8")) as unknown;
    if (!isValidArtifactShape(raw)) return null;
    const valid = await verifyLoadedArtifact(raw, 0);
    return valid ? raw : null;
  } catch {
    return null;
  }
};

/**
 * Loads the pre-signed route feed artifact with ZERO Prisma/Neon database queries.
 */
export const loadStaticRouteFeedArtifact = async (options?: {
  forceRefresh?: boolean;
}): Promise<{
  artifact: GhostRouteFeedArtifact;
  byUrl: Map<string, GhostRouteFeedEntry[]>;
  source: "remote_static" | "bundled_static" | "empty_bootstrap";
  isExpired: boolean;
  ageSeconds: number;
}> => {
  const now = Date.now();
  if (!options?.forceRefresh && feedMemoryCache && now - feedMemoryCache.loadedAtMs < REMOTE_FEED_TTL_MS) {
    const issuedMs = Date.parse(feedMemoryCache.artifact.payload.issuedAt);
    const expiresMs = Date.parse(feedMemoryCache.artifact.payload.expiresAt);
    return {
      artifact: feedMemoryCache.artifact,
      byUrl: feedMemoryCache.byUrl,
      source: feedMemoryCache.source,
      isExpired: !Number.isFinite(expiresMs) || now > expiresMs,
      ageSeconds: Number.isFinite(issuedMs) ? Math.max(0, Math.floor((now - issuedMs) / 1000)) : 0,
    };
  }

  const minSeq = feedMemoryCache?.highestSequenceSeen ?? 0;
  const remoteStaticUrl = process.env.GHOST_STATIC_FEED_URL?.trim();

  if (remoteStaticUrl) {
    const probe = await ssrfSafeProbeHttps({
      url: remoteStaticUrl,
      method: "GET",
      timeoutMs: 3_500,
      maxBytes: 1024 * 1024,
      acceptHeader: "application/json",
    });
    if (probe.ok && probe.statusCode === 200) {
      try {
        const parsed = JSON.parse(probe.bodyText) as unknown;
        if (isValidArtifactShape(parsed) && (await verifyLoadedArtifact(parsed, minSeq))) {
          feedMemoryCache = {
            artifact: parsed,
            byUrl: indexEntriesByUrl(parsed.payload.routes),
            loadedAtMs: now,
            highestSequenceSeen: Math.max(minSeq, parsed.payload.sequence),
            source: "remote_static",
          };
        }
      } catch {
        // Keep last good cache or fall back to bundled static file
      }
    }
  }

  if (!feedMemoryCache || options?.forceRefresh) {
    const bundled = await readBundledStaticArtifact();
    if (bundled && (!feedMemoryCache || bundled.payload.sequence >= feedMemoryCache.highestSequenceSeen)) {
      feedMemoryCache = {
        artifact: bundled,
        byUrl: indexEntriesByUrl(bundled.payload.routes),
        loadedAtMs: now,
        highestSequenceSeen: Math.max(minSeq, bundled.payload.sequence),
        source: "bundled_static",
      };
    }
  }

  if (!feedMemoryCache) {
    const empty = buildEmptyBootstrapArtifact();
    feedMemoryCache = {
      artifact: empty,
      byUrl: new Map(),
      loadedAtMs: now,
      highestSequenceSeen: 0,
      source: "empty_bootstrap",
    };
  } else {
    feedMemoryCache.loadedAtMs = now;
  }

  const issuedMs = Date.parse(feedMemoryCache.artifact.payload.issuedAt);
  const expiresMs = Date.parse(feedMemoryCache.artifact.payload.expiresAt);
  return {
    artifact: feedMemoryCache.artifact,
    byUrl: feedMemoryCache.byUrl,
    source: feedMemoryCache.source,
    isExpired: !Number.isFinite(expiresMs) || now > expiresMs,
    ageSeconds: Number.isFinite(issuedMs) ? Math.max(0, Math.floor((now - issuedMs) / 1000)) : 0,
  };
};

export const invalidateStaticRouteFeedCache = (): void => {
  feedMemoryCache = null;
};

export const lookupRoutesInStaticFeed = (input: {
  artifact: GhostRouteFeedArtifact;
  byUrl: Map<string, GhostRouteFeedEntry[]>;
  routeOrQuery: string;
}): {
  exactCanonicalUrl: string | null;
  matches: GhostRouteFeedEntry[];
} => {
  const trimmed = input.routeOrQuery.trim();
  if (!trimmed) {
    return { exactCanonicalUrl: null, matches: [] };
  }

  const canonical = canonicalizeX402ResourceUrl(trimmed);
  if (canonical) {
    const exact = input.byUrl.get(canonical.toLowerCase()) ?? [];
    return { exactCanonicalUrl: canonical, matches: exact };
  }

  const needle = trimmed.toLowerCase().slice(0, 120);
  const matches = input.artifact.payload.routes
    .filter(
      (r) =>
        r.canonicalUrl.toLowerCase().includes(needle) ||
        (r.title && r.title.toLowerCase().includes(needle)) ||
        (r.agentId && r.agentId.toLowerCase() === needle) ||
        (r.currentPayTo && r.currentPayTo.toLowerCase() === needle),
    )
    .slice(0, 25);

  return { exactCanonicalUrl: null, matches };
};

export const evaluateChallengeAgainstStaticFeed = (input: {
  artifact: GhostRouteFeedArtifact;
  byUrl: Map<string, GhostRouteFeedEntry[]>;
  challenge: ChallengeEvaluationInput;
  purchaseId?: string | null;
  issuerAddress: string;
  keyId: string;
  nowMs?: number;
  verdictTtlSeconds?: number;
}): GhostPreflightVerdictPayload => {
  const nowMs = input.nowMs ?? Date.now();
  const ttlSec = Math.max(60, Math.min(input.verdictTtlSeconds ?? 300, 3600));
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();

  const method = (input.challenge.method ?? "GET").trim().toUpperCase();
  const scheme = (input.challenge.scheme ?? "exact").trim().toLowerCase();
  const canonicalResource = canonicalizeX402ResourceUrl(input.challenge.resource) ?? input.challenge.resource.trim();
  const payTo = input.challenge.payTo.trim().toLowerCase();
  const assetAddress = input.challenge.assetAddress.trim().toLowerCase();
  const amountBig = /^\d+$/.test(input.challenge.amountAtomic.trim())
    ? BigInt(input.challenge.amountAtomic.trim())
    : -1n;
  const preflightFeeBig =
    input.challenge.preflightFeeAtomic && /^\d+$/.test(input.challenge.preflightFeeAtomic.trim())
      ? BigInt(input.challenge.preflightFeeAtomic.trim())
      : 0n;
  const buyerCapBig =
    input.challenge.buyerCapAtomic && /^\d+$/.test(input.challenge.buyerCapAtomic.trim())
      ? BigInt(input.challenge.buyerCapAtomic.trim())
      : null;

  const reasonCodes: PreflightReasonCode[] = [];
  let decision: PreflightDecision = "ALLOW";

  // 1. Explicit STOP policy checks
  if (
    scheme !== "exact" ||
    input.challenge.chainId !== BASE_MAINNET_CHAIN_ID ||
    assetAddress !== BASE_USDC_ADDRESS ||
    amountBig <= 0n ||
    !/^0x[a-f0-9]{40}$/.test(payTo)
  ) {
    decision = "STOP";
    reasonCodes.push("UNSUPPORTED_OFFER");
  }

  if (buyerCapBig !== null && amountBig >= 0n && amountBig + preflightFeeBig > buyerCapBig) {
    decision = "STOP";
    reasonCodes.push("BUYER_CAP_EXCEEDED");
  }

  // 2. Match against static feed
  const feedExpiresMs = Date.parse(input.artifact.payload.expiresAt);
  const feedExpired = !Number.isFinite(feedExpiresMs) || nowMs > feedExpiresMs;

  const candidates = input.byUrl.get(canonicalResource.toLowerCase()) ?? [];
  const matched =
    candidates.find((c) => c.method.toUpperCase() === method) ?? candidates[0] ?? null;

  if (decision !== "STOP") {
    if (feedExpired) {
      decision = "HOLD";
      reasonCodes.push("STALE_FEED");
    }

    if (!matched) {
      decision = "HOLD";
      reasonCodes.push("UNKNOWN_ROUTE");
    } else {
      const lastValidMs = matched.lastValidObservationAt ? Date.parse(matched.lastValidObservationAt) : NaN;
      if (!Number.isFinite(lastValidMs) || nowMs - lastValidMs > MAX_OBSERVATION_STALE_MS) {
        decision = "HOLD";
        reasonCodes.push("STALE_OBSERVATION");
      }

      if (matched.healthStatus === "UNREACHABLE" || matched.healthStatus === "INVALID_CHALLENGE") {
        decision = "HOLD";
        reasonCodes.push("BACKEND_UNHEALTHY");
      }

      if (!matched.currentPayTo || matched.currentPayTo.toLowerCase() !== payTo) {
        decision = "HOLD";
        reasonCodes.push("PAYEE_MISMATCH");
      } else if (matched.payToStatus === "ROTATED") {
        decision = "HOLD";
        reasonCodes.push("PAYEE_ROTATED");
      } else if (matched.payToCooldownUntil && Date.parse(matched.payToCooldownUntil) > nowMs) {
        decision = "HOLD";
        reasonCodes.push("PAYEE_COOLDOWN_ACTIVE");
      }

      if (matched.healthStatus === "PRICE_SPIKE") {
        decision = "HOLD";
        reasonCodes.push("PRICE_SPIKE");
      } else if (matched.median7dPriceAtomic && /^\d+$/.test(matched.median7dPriceAtomic)) {
        const medianBig = BigInt(matched.median7dPriceAtomic);
        if (medianBig > 0n && amountBig > medianBig * 5n) {
          decision = "HOLD";
          reasonCodes.push("PRICE_SPIKE");
        } else if (matched.latestPriceAtomic && /^\d+$/.test(matched.latestPriceAtomic)) {
          const latestBig = BigInt(matched.latestPriceAtomic);
          if (latestBig > 0n && amountBig > latestBig * 2n) {
            decision = "HOLD";
            reasonCodes.push("PRICE_ABOVE_OBSERVED_BASELINE");
          }
        }
      } else if (matched.latestPriceAtomic && /^\d+$/.test(matched.latestPriceAtomic)) {
        const latestBig = BigInt(matched.latestPriceAtomic);
        if (latestBig > 0n && amountBig > latestBig * 2n) {
          decision = "HOLD";
          reasonCodes.push("PRICE_ABOVE_OBSERVED_BASELINE");
        }
      }
    }

    if (reasonCodes.length === 0) {
      decision = "ALLOW";
      reasonCodes.push("OBSERVED_TERMS_MATCH");
    }
  }

  return {
    schemaVersion: GHOST_PREFLIGHT_VERDICT_SCHEMA_VERSION,
    purchaseId: input.purchaseId ?? null,
    decision,
    reasonCodes,
    issuerAddress: input.issuerAddress,
    keyId: input.keyId,
    snapshotSequence: input.artifact.payload.sequence,
    evidenceObservedAt: matched?.lastValidObservationAt ?? null,
    issuedAt,
    expiresAt,
    boundChallenge: {
      canonicalResource,
      method,
      scheme: "exact",
      chainId: input.challenge.chainId,
      assetAddress,
      payTo,
      maxAmountAtomic: amountBig >= 0n ? amountBig.toString() : "0",
      buyerCapAtomic: buyerCapBig !== null ? buyerCapBig.toString() : null,
    },
    routeSummary: {
      knownRoute: Boolean(matched),
      healthStatus: matched?.healthStatus ?? null,
      payToStatus: matched?.payToStatus ?? "UNOBSERVED",
      observedPayTo: matched?.currentPayTo ?? null,
      observedLatestPriceAtomic: matched?.latestPriceAtomic ?? null,
      observedMedian7dPriceAtomic: matched?.median7dPriceAtomic ?? null,
    },
  };
};
