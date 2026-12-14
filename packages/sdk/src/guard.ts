import { wrapFetchWithPayment, type PaymentRequirementsSelector } from "x402-fetch";
import { createSigner, type PaymentRequirements, type Signer } from "x402/types";
import { getAddress, hexToBytes, keccak256, recoverMessageAddress, stringToHex, type Address } from "viem";

export const GHOST_GUARD_FEED_SCHEMA = "ghost-route-feed/v1" as const;
export const GHOST_BASE_USDC_ADDRESS = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
export const GHOST_PREFLIGHT_FEE_ATOMIC = 10_000n; // $0.01 USDC

export type GhostGuardDecisionKind = "ALLOW" | "HOLD" | "STOP";

export type GhostGuardReasonCode =
  | "OBSERVED_TERMS_MATCH"
  | "PAYEE_ROTATED"
  | "PAYEE_MISMATCH"
  | "PAYEE_COOLDOWN_ACTIVE"
  | "PRICE_SPIKE"
  | "PRICE_ABOVE_OBSERVED_BASELINE"
  | "BUYER_CAP_EXCEEDED"
  | "UNKNOWN_ROUTE"
  | "STALE_FEED"
  | "STALE_OBSERVATION"
  | "BACKEND_UNHEALTHY"
  | "UNSUPPORTED_OFFER"
  | "FAIL_OPEN_MICRO_SPEND";

export type GhostFeedRouteItem = {
  routeKey: string;
  canonicalUrl: string;
  method: string;
  scheme: string;
  x402Version: 1 | 2;
  chainId: number;
  networkLabel: string;
  asset: string;
  assetAddress: string | null;
  currentPayTo: string | null;
  payToStatus: "STABLE" | "ROTATED" | "UNOBSERVED";
  payToCooldownUntil: string | null;
  latestPriceAtomic: string | null;
  median7dPriceAtomic: string | null;
  healthStatus: string;
  lastValidObservationAt: string | null;
};

export type GhostSignedRouteFeed = {
  payload: {
    schemaVersion: string;
    issuerAddress: string;
    keyId: string;
    sequence: number;
    issuedAt: string;
    expiresAt: string;
    chainId: number;
    routes: GhostFeedRouteItem[];
  };
  verification: {
    hashAlgorithm: string;
    signatureScheme: string;
    artifactHash: `0x${string}`;
    signature: `0x${string}`;
  };
};

export type CheckedChallengeOffer = {
  canonicalResource: string;
  method: string;
  scheme: "exact";
  network: "base";
  chainId: 8453;
  assetAddress: string;
  payTo: string;
  amountAtomic: bigint;
};

export type GhostGuardEvaluation = {
  decision: GhostGuardDecisionKind;
  reasonCodes: GhostGuardReasonCode[];
  feedSequence: number;
  offer: CheckedChallengeOffer;
};

export class GhostGuardBlockedError extends Error {
  readonly evaluation: GhostGuardEvaluation;

  constructor(evaluation: GhostGuardEvaluation) {
    super(
      `GhostGuard blocked x402 payment (${evaluation.decision}: ${evaluation.reasonCodes.join(", ")}) for ${evaluation.offer.canonicalResource}`,
    );
    this.name = "GhostGuardBlockedError";
    this.evaluation = evaluation;
  }
}

export class GhostGuardOfferMutatedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhostGuardOfferMutatedError";
  }
}

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (typeof value === "bigint") return value.toString();
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort((a, b) => a.localeCompare(b))
      .reduce<Record<string, unknown>>((acc, key) => {
        const nextVal = sortKeysDeep((value as Record<string, unknown>)[key]);
        if (nextVal !== undefined) acc[key] = nextVal;
        return acc;
      }, {});
  }
  return value;
};

export const verifyGhostRouteFeedArtifact = async (input: {
  artifact: GhostSignedRouteFeed;
  pinnedIssuerAddress?: string | null;
  minSequence?: number;
}): Promise<boolean> => {
  const { artifact } = input;
  if (artifact?.payload?.schemaVersion !== GHOST_GUARD_FEED_SCHEMA) return false;
  if (typeof artifact.payload.sequence !== "number") return false;
  if (input.minSequence !== undefined && artifact.payload.sequence < input.minSequence) return false;
  if (!/^0x[a-fA-F0-9]{130}$/.test(artifact.verification?.signature ?? "")) return false;

  const canonical = JSON.stringify(sortKeysDeep(artifact.payload));
  const computedHash = keccak256(stringToHex(canonical));
  if (
    artifact.verification.artifactHash &&
    artifact.verification.artifactHash.toLowerCase() !== computedHash.toLowerCase()
  ) {
    return false;
  }

  let recovered: string;
  try {
    recovered = (
      await recoverMessageAddress({
        message: { raw: hexToBytes(computedHash) },
        signature: artifact.verification.signature,
      })
    ).toLowerCase();
  } catch {
    return false;
  }

  if (recovered !== artifact.payload.issuerAddress.toLowerCase()) return false;
  if (input.pinnedIssuerAddress) {
    try {
      const pinned = getAddress(input.pinnedIssuerAddress.trim() as Address).toLowerCase();
      if (recovered !== pinned) return false;
    } catch {
      return false;
    }
  }

  return true;
};

const canonicalizeHttpsUrl = (rawUrl: string): string | null => {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== "443") return null;
    const pathname = parsed.pathname.replace(/\/{2,}/g, "/") || "/";
    return `https://${parsed.hostname.toLowerCase()}${pathname}`;
  } catch {
    return null;
  }
};

const decodeBase64Flexible = (raw: string): string | null => {
  const compact = raw.replace(/\s+/g, "");
  if (!compact || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) return null;
  const standard = compact.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = standard.length % 4;
  if (remainder === 1) return null;
  const padded = remainder === 0 ? standard : `${standard}${"=".repeat(4 - remainder)}`;
  return Buffer.from(padded, "base64").toString("utf8");
};

const extractOfferFrom402Response = async (
  canonicalResource: string,
  method: string,
  response: Response,
): Promise<CheckedChallengeOffer | null> => {
  const cloned = response.clone();
  const v2Header = cloned.headers.get("payment-required");
  let rawAccepts: unknown[] | null = null;

  if (v2Header) {
    try {
      const jsonStr = decodeBase64Flexible(v2Header);
      if (jsonStr === null) return null;
      const parsed = JSON.parse(jsonStr) as { accepts?: unknown[] };
      if (Array.isArray(parsed?.accepts)) rawAccepts = parsed.accepts;
    } catch {
      return null;
    }
  }

  if (!rawAccepts) {
    try {
      const bodyJson = (await cloned.json()) as { accepts?: unknown[] };
      if (Array.isArray(bodyJson?.accepts)) rawAccepts = bodyJson.accepts;
    } catch {
      return null;
    }
  }

  if (!rawAccepts) return null;

  for (const item of rawAccepts) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const scheme = typeof rec.scheme === "string" ? rec.scheme.trim().toLowerCase() : "";
    const net = typeof rec.network === "string" ? rec.network.trim().toLowerCase() : "";
    if (scheme !== "exact" || (net !== "base" && net !== "eip155:8453")) continue;

    const rawPayTo = typeof rec.payTo === "string" ? rec.payTo.trim() : "";
    const rawAsset = typeof rec.asset === "string" ? rec.asset.trim() : GHOST_BASE_USDC_ADDRESS;
    const rawAmt = rec.amount ?? rec.maxAmountRequired;
    const amtStr =
      typeof rawAmt === "string" && /^\d+$/.test(rawAmt.trim())
        ? rawAmt.trim()
        : typeof rawAmt === "number" && Number.isSafeInteger(rawAmt) && rawAmt > 0
          ? String(rawAmt)
          : null;
    if (!amtStr || !/^0x[a-fA-F0-9]{40}$/.test(rawPayTo)) continue;

    const payTo = getAddress(rawPayTo as Address).toLowerCase();
    const assetAddress =
      rawAsset.toUpperCase() === "USDC"
        ? GHOST_BASE_USDC_ADDRESS
        : /^0x[a-fA-F0-9]{40}$/.test(rawAsset)
          ? getAddress(rawAsset as Address).toLowerCase()
          : null;
    if (assetAddress !== GHOST_BASE_USDC_ADDRESS) continue;

    const amountAtomic = BigInt(amtStr);
    if (amountAtomic <= 0n) continue;

    return {
      canonicalResource,
      method,
      scheme: "exact",
      network: "base",
      chainId: 8453,
      assetAddress,
      payTo,
      amountAtomic,
    };
  }

  return null;
};

export type GhostGuardOptions = {
  signer?: Signer;
  privateKey?: `0x${string}`;
  fetchImpl?: typeof globalThis.fetch;
  ghostBaseUrl?: string;
  pinnedIssuerAddress?: string | null;
  staticFeedOverride?: GhostSignedRouteFeed | null;
  feedRefreshTtlMs?: number;
  mode?: "enforce" | "shadow";
  maxTotalSpendAtomic?: bigint | string | number;
  failOpenUnderAtomic?: bigint | string | number;
  paidPreflightAboveAtomic?: bigint | string | number | null;
  onDecision?: (evaluation: GhostGuardEvaluation) => void;
};

const toBigIntOptional = (val: bigint | string | number | null | undefined): bigint | null => {
  if (val == null) return null;
  if (typeof val === "bigint") return val;
  if (typeof val === "number") return Number.isSafeInteger(val) && val >= 0 ? BigInt(val) : null;
  const trimmed = val.trim();
  return /^\d+$/.test(trimmed) ? BigInt(trimmed) : null;
};

export const evaluateOfferWithVerifiedFeed = (input: {
  offer: CheckedChallengeOffer;
  feed: GhostSignedRouteFeed | null;
  maxTotalSpendAtomic?: bigint | null;
  failOpenUnderAtomic?: bigint | null;
  includePreflightFee?: boolean;
  nowMs?: number;
}): GhostGuardEvaluation => {
  const nowMs = input.nowMs ?? Date.now();
  const { offer, feed } = input;
  const extraFee = input.includePreflightFee ? GHOST_PREFLIGHT_FEE_ATOMIC : 0n;

  if (
    input.maxTotalSpendAtomic != null &&
    offer.amountAtomic + extraFee > input.maxTotalSpendAtomic
  ) {
    return {
      decision: "STOP",
      reasonCodes: ["BUYER_CAP_EXCEEDED"],
      feedSequence: feed?.payload.sequence ?? 0,
      offer,
    };
  }

  const reasons: GhostGuardReasonCode[] = [];
  const expiresMs = feed ? Date.parse(feed.payload.expiresAt) : NaN;
  const isFeedExpired = !feed || !Number.isFinite(expiresMs) || nowMs > expiresMs;
  if (isFeedExpired) {
    reasons.push("STALE_FEED");
  }

  const matched = feed?.payload.routes.find(
    (r) =>
      r.canonicalUrl.toLowerCase() === offer.canonicalResource.toLowerCase() &&
      r.method.toUpperCase() === offer.method.toUpperCase(),
  ) ??
    feed?.payload.routes.find(
      (r) => r.canonicalUrl.toLowerCase() === offer.canonicalResource.toLowerCase(),
    ) ??
    null;

  let hardAnomaly = false;
  if (!matched) {
    reasons.push("UNKNOWN_ROUTE");
  } else {
    if (matched.healthStatus === "UNREACHABLE" || matched.healthStatus === "INVALID_CHALLENGE") {
      reasons.push("BACKEND_UNHEALTHY");
      hardAnomaly = true;
    }
    if (!matched.currentPayTo || matched.currentPayTo.toLowerCase() !== offer.payTo) {
      reasons.push("PAYEE_MISMATCH");
      hardAnomaly = true;
    } else if (matched.payToStatus === "ROTATED") {
      reasons.push("PAYEE_ROTATED");
      hardAnomaly = true;
    } else if (matched.payToCooldownUntil && Date.parse(matched.payToCooldownUntil) > nowMs) {
      reasons.push("PAYEE_COOLDOWN_ACTIVE");
      hardAnomaly = true;
    }

    if (matched.healthStatus === "PRICE_SPIKE") {
      reasons.push("PRICE_SPIKE");
      hardAnomaly = true;
    } else if (matched.median7dPriceAtomic && /^\d+$/.test(matched.median7dPriceAtomic)) {
      const med = BigInt(matched.median7dPriceAtomic);
      if (med > 0n && offer.amountAtomic > med * 5n) {
        reasons.push("PRICE_SPIKE");
        hardAnomaly = true;
      } else if (matched.latestPriceAtomic && /^\d+$/.test(matched.latestPriceAtomic)) {
        const latest = BigInt(matched.latestPriceAtomic);
        if (latest > 0n && offer.amountAtomic > latest * 2n) {
          reasons.push("PRICE_ABOVE_OBSERVED_BASELINE");
          hardAnomaly = true;
        }
      }
    }
  }

  if (reasons.length === 0) {
    return {
      decision: "ALLOW",
      reasonCodes: ["OBSERVED_TERMS_MATCH"],
      feedSequence: feed?.payload.sequence ?? 0,
      offer,
    };
  }

  // Only allow micro fail-open when there is NO active payee/price/health anomaly
  if (
    !hardAnomaly &&
    input.failOpenUnderAtomic != null &&
    offer.amountAtomic <= input.failOpenUnderAtomic
  ) {
    return {
      decision: "ALLOW",
      reasonCodes: [...reasons, "FAIL_OPEN_MICRO_SPEND"],
      feedSequence: feed?.payload.sequence ?? 0,
      offer,
    };
  }

  return {
    decision: "HOLD",
    reasonCodes: reasons,
    feedSequence: feed?.payload.sequence ?? 0,
    offer,
  };
};

export const createGhostGuardedFetch = (options: GhostGuardOptions): typeof globalThis.fetch => {
  const baseFetch = options.fetchImpl ?? globalThis.fetch;
  const ghostBaseUrl = (options.ghostBaseUrl ?? "https://ghostprotocol.cc").replace(/\/+$/, "");
  const feedTtlMs = Math.max(5_000, options.feedRefreshTtlMs ?? 60_000);
  const mode = options.mode ?? "enforce";
  const maxTotalSpendAtomic = toBigIntOptional(options.maxTotalSpendAtomic);
  const failOpenUnderAtomic = toBigIntOptional(options.failOpenUnderAtomic);
  const paidPreflightAboveAtomic = toBigIntOptional(options.paidPreflightAboveAtomic);

  let cachedFeed: GhostSignedRouteFeed | null = options.staticFeedOverride ?? null;
  let cachedAtMs = options.staticFeedOverride ? Date.now() : 0;
  let highestSeq = options.staticFeedOverride?.payload.sequence ?? 0;
  let signerPromise: Promise<Signer> | null = null;

  const getSigner = async (): Promise<Signer> => {
    if (options.signer) return options.signer;
    if (!options.privateKey) {
      throw new Error("createGhostGuardedFetch requires either options.signer or options.privateKey.");
    }
    if (!signerPromise) {
      signerPromise = createSigner("base", options.privateKey);
    }
    return signerPromise;
  };

  const refreshFeedIfNeeded = async (): Promise<GhostSignedRouteFeed | null> => {
    if (options.staticFeedOverride) return options.staticFeedOverride;
    const now = Date.now();
    if (cachedFeed && now - cachedAtMs < feedTtlMs) return cachedFeed;

    try {
      const res = await baseFetch(`${ghostBaseUrl}/api/trust/feed`, {
        method: "GET",
        redirect: "error",
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const json = (await res.json()) as { artifact?: GhostSignedRouteFeed };
        if (
          json?.artifact &&
          (await verifyGhostRouteFeedArtifact({
            artifact: json.artifact,
            pinnedIssuerAddress: options.pinnedIssuerAddress,
            minSequence: highestSeq,
          }))
        ) {
          cachedFeed = json.artifact;
          cachedAtMs = now;
          highestSeq = Math.max(highestSeq, json.artifact.payload.sequence);
        }
      }
    } catch {
      // Retain last verified feed if network fails
    }

    return cachedFeed;
  };

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

    // Step 1: Unpaid request with redirects blocked so origin/terms cannot silently shift
    const unpaidRes = await baseFetch(input, {
      ...init,
      redirect: "error",
    });

    if (unpaidRes.status !== 402) {
      return unpaidRes;
    }

    const canonicalResource = canonicalizeHttpsUrl(urlStr);
    if (!canonicalResource) {
      const blockedEval: GhostGuardEvaluation = {
        decision: "STOP",
        reasonCodes: ["UNSUPPORTED_OFFER"],
        feedSequence: highestSeq,
        offer: {
          canonicalResource: urlStr,
          method,
          scheme: "exact",
          network: "base",
          chainId: 8453,
          assetAddress: GHOST_BASE_USDC_ADDRESS,
          payTo: "0x0000000000000000000000000000000000000000",
          amountAtomic: 0n,
        },
      };
      options.onDecision?.(blockedEval);
      if (mode === "enforce") throw new GhostGuardBlockedError(blockedEval);
      return unpaidRes;
    }

    // Step 2: Parse exact challenge BEFORE signing
    const offer = await extractOfferFrom402Response(canonicalResource, method, unpaidRes);
    if (!offer) {
      const unsupportedEval: GhostGuardEvaluation = {
        decision: "STOP",
        reasonCodes: ["UNSUPPORTED_OFFER"],
        feedSequence: highestSeq,
        offer: {
          canonicalResource,
          method,
          scheme: "exact",
          network: "base",
          chainId: 8453,
          assetAddress: GHOST_BASE_USDC_ADDRESS,
          payTo: "0x0000000000000000000000000000000000000000",
          amountAtomic: 0n,
        },
      };
      options.onDecision?.(unsupportedEval);
      if (mode === "enforce") throw new GhostGuardBlockedError(unsupportedEval);
      return unpaidRes;
    }

    // Step 3: Local warm-cache feed evaluation (<2ms once cached)
    const feed = await refreshFeedIfNeeded();
    const isSelfPreflight = canonicalResource.toLowerCase() === `${ghostBaseUrl.toLowerCase()}/api/trust/preflight`;
    const willEscalatePreflight =
      !isSelfPreflight &&
      paidPreflightAboveAtomic != null &&
      offer.amountAtomic >= paidPreflightAboveAtomic;

    let evaluation = evaluateOfferWithVerifiedFeed({
      offer,
      feed,
      maxTotalSpendAtomic,
      failOpenUnderAtomic,
      includePreflightFee: willEscalatePreflight,
    });

    // Optional non-recursive paid preflight escalation when local evaluation returned HOLD
    if (evaluation.decision === "HOLD" && willEscalatePreflight) {
      try {
        const signer = await getSigner();
        const preflightPaidFetch = wrapFetchWithPayment(
          (reqInput, reqInit) => baseFetch(reqInput, { ...reqInit, redirect: "error" }),
          signer,
          GHOST_PREFLIGHT_FEE_ATOMIC,
        );
        const pfRes = await preflightPaidFetch(`${ghostBaseUrl}/api/trust/preflight`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            resource: offer.canonicalResource,
            method: offer.method,
            scheme: offer.scheme,
            chainId: offer.chainId,
            assetAddress: offer.assetAddress,
            payTo: offer.payTo,
            amountAtomic: offer.amountAtomic.toString(),
            buyerCapAtomic: maxTotalSpendAtomic?.toString() ?? null,
          }),
        });
        if (pfRes.ok) {
          const pfJson = (await pfRes.json()) as {
            verdict?: { decision?: GhostGuardDecisionKind; reasonCodes?: GhostGuardReasonCode[]; snapshotSequence?: number };
          };
          if (pfJson?.verdict?.decision) {
            evaluation = {
              decision: pfJson.verdict.decision,
              reasonCodes: pfJson.verdict.reasonCodes ?? evaluation.reasonCodes,
              feedSequence: pfJson.verdict.snapshotSequence ?? evaluation.feedSequence,
              offer,
            };
          }
        }
      } catch {
        // Retain conservative HOLD evaluation when preflight is unavailable
      }
    }

    options.onDecision?.(evaluation);

    if (mode === "enforce" && evaluation.decision !== "ALLOW") {
      throw new GhostGuardBlockedError(evaluation);
    }

    // Step 4: Sign & pay pinned strictly to the exact checked offer (aborts if seller mutates terms!)
    const signer = await getSigner();
    let first402Replayed = false;
    const pinnedTransport: typeof globalThis.fetch = async (reqInput, reqInit) => {
      // Reuse the exact initial 402 response so seller cannot bait-and-switch before signing
      if (!first402Replayed) {
        first402Replayed = true;
        return unpaidRes.clone();
      }
      return baseFetch(reqInput, { ...reqInit, redirect: "error" });
    };

    const pinnedSelector: PaymentRequirementsSelector = (accepts: PaymentRequirements[]) => {
      const exactMatch = accepts.find((candidate) => {
        const payToMatch = candidate.payTo.toLowerCase() === offer.payTo.toLowerCase();
        const assetMatch = candidate.asset.toLowerCase() === offer.assetAddress.toLowerCase();
        const netMatch = candidate.network === "base";
        const amtMatch = BigInt(candidate.maxAmountRequired) === offer.amountAtomic;
        return candidate.scheme === "exact" && payToMatch && assetMatch && netMatch && amtMatch;
      });
      if (!exactMatch) {
        throw new GhostGuardOfferMutatedError(
          `Downstream x402 offer did not match checked terms for ${offer.canonicalResource}`,
        );
      }
      return exactMatch;
    };

    const payingFetch = wrapFetchWithPayment(
      pinnedTransport,
      signer,
      offer.amountAtomic,
      pinnedSelector,
    );

    return payingFetch(input instanceof URL ? input.toString() : input, init);
  };
};
