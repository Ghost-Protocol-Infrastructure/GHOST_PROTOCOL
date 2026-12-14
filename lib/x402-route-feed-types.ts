export const GHOST_ROUTE_FEED_SCHEMA_VERSION = "ghost-route-feed/v1" as const;
export const GHOST_PREFLIGHT_VERDICT_SCHEMA_VERSION = "ghost-preflight-verdict/v1" as const;
export const BASE_MAINNET_CHAIN_ID = 8453 as const;
export const BASE_MAINNET_CAIP2 = "eip155:8453" as const;
export const BASE_USDC_ADDRESS = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;

export type X402ProtocolVersion = 1 | 2;

export type RouteHealthStatus =
  | "OBSERVED_OK"
  | "PAYEE_ROTATED"
  | "PRICE_SPIKE"
  | "UNREACHABLE"
  | "INVALID_CHALLENGE";

export type PreflightDecision = "ALLOW" | "HOLD" | "STOP";

export type PreflightReasonCode =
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
  | "UNSUPPORTED_OFFER";

export type ParsedX402ChallengeOffer = {
  x402Version: X402ProtocolVersion;
  scheme: "exact";
  chainId: number;
  networkLabel: string;
  asset: "USDC";
  assetAddress: string;
  payTo: string;
  priceAtomic: string;
  maxTimeoutSeconds: number | null;
  canonicalUrl: string;
  method: "GET" | "POST";
  offerIdentity: string;
  challengeDigest: string;
  description: string | null;
};

export type GhostRouteFeedEntry = {
  routeKey: string;
  canonicalUrl: string;
  method: string;
  scheme: string;
  x402Version: X402ProtocolVersion;
  chainId: number;
  networkLabel: string;
  asset: string;
  assetAddress: string | null;
  offerIdentity: string;
  discoverySource: "CDP_CATALOG" | "ERC8004_CARD" | "MANUAL";
  agentId: string | null;
  title: string | null;
  description: string | null;
  observedTermsLabel: "Observed Payment Terms";
  currentPayTo: string | null;
  previousPayTo: string | null;
  payToStatus: "STABLE" | "ROTATED" | "UNOBSERVED";
  payToRotatedAt: string | null;
  payToCooldownUntil: string | null;
  latestPriceAtomic: string | null;
  median7dPriceAtomic: string | null;
  sampleCount7d: number;
  priceDriftBps: number | null;
  priceSpikeDetectedAt: string | null;
  healthStatus: RouteHealthStatus;
  lastHttpStatus: number | null;
  lastLatencyMs: number | null;
  lastAttemptAt: string | null;
  lastValidObservationAt: string | null;
  uptime7dPct?: number | null;
  totalAttempts7d?: number;
  payToFirstSeenAt?: string | null;
};

export type GhostRouteFeedPayload = {
  schemaVersion: typeof GHOST_ROUTE_FEED_SCHEMA_VERSION;
  issuerAddress: string;
  keyId: string;
  sequence: number;
  issuedAt: string;
  expiresAt: string;
  chainId: number;
  totalRoutes: number;
  liveObservedRoutes: number;
  payeeRotatedRoutes: number;
  priceSpikeRoutes: number;
  routes: GhostRouteFeedEntry[];
};

export type GhostRouteFeedArtifact = {
  payload: GhostRouteFeedPayload;
  verification: {
    hashAlgorithm: "keccak256";
    signatureScheme: "eip191";
    artifactHash: `0x${string}`;
    signature: `0x${string}`;
  };
};

export type ChallengeEvaluationInput = {
  resource: string;
  method?: string;
  scheme?: string;
  chainId: number;
  assetAddress: string;
  payTo: string;
  amountAtomic: string;
  buyerCapAtomic?: string | null;
  maxUnverifiedAtomic?: string | null;
  preflightFeeAtomic?: string | null;
};

export type GhostPreflightVerdictPayload = {
  schemaVersion: typeof GHOST_PREFLIGHT_VERDICT_SCHEMA_VERSION;
  purchaseId: string | null;
  decision: PreflightDecision;
  reasonCodes: PreflightReasonCode[];
  issuerAddress: string;
  keyId: string;
  snapshotSequence: number;
  evidenceObservedAt: string | null;
  issuedAt: string;
  expiresAt: string;
  boundChallenge: {
    canonicalResource: string;
    method: string;
    scheme: "exact";
    chainId: number;
    assetAddress: string;
    payTo: string;
    maxAmountAtomic: string;
    buyerCapAtomic: string | null;
  };
  routeSummary: {
    knownRoute: boolean;
    healthStatus: RouteHealthStatus | null;
    payToStatus: "STABLE" | "ROTATED" | "UNOBSERVED";
    observedPayTo: string | null;
    observedLatestPriceAtomic: string | null;
    observedMedian7dPriceAtomic: string | null;
  };
};

export type LiveX402ProbeAnomalyFlag =
  | "PAYEE_MISMATCH_VS_BASELINE"
  | "LIVE_PRICE_SPIKE_VS_7D_MEDIAN"
  | "ROUTE_IN_PAYEE_COOLDOWN"
  | "UNINDEXED_ROUTE";

export type LiveX402ProbeReport = {
  ok: boolean;
  probeLabel: "Live Unauthenticated HTTP 402 Handshake";
  probedAt: string;
  requestedUrl: string;
  canonicalUrl: string | null;
  methodAttempted: "GET" | "POST";
  retriedWithPost: boolean;
  httpStatus: number | null;
  latencyMs: number;
  errorCode: string | null;
  liveOffer: {
    x402Version: X402ProtocolVersion;
    scheme: "exact";
    chainId: number;
    networkLabel: string;
    asset: "USDC";
    assetAddress: string;
    payTo: string;
    priceAtomic: string;
    maxTimeoutSeconds: number | null;
    challengeDigest: string;
    description: string | null;
  } | null;
  baseline: {
    feedSequence: number;
    feedIssuedAt: string;
    feedIsExpired: boolean;
    indexed: boolean;
    route: GhostRouteFeedEntry | null;
  };
  comparison: {
    payToMatchesBaseline: boolean | null;
    livePriceDriftVsMedianBps: number | null;
    anomalyFlags: LiveX402ProbeAnomalyFlag[];
  };
};
