import { createHash } from "node:crypto";
import { getAddress, type Address } from "viem";
import {
  BASE_MAINNET_CAIP2,
  BASE_MAINNET_CHAIN_ID,
  BASE_USDC_ADDRESS,
  type ParsedX402ChallengeOffer,
  type X402ProtocolVersion,
} from "./x402-route-feed-types";

const MAX_CANONICAL_URL_LENGTH = 512;
const MAX_DESCRIPTION_LENGTH = 240;

export const canonicalizeX402ResourceUrl = (rawUrl: string): string | null => {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== "443") return null;

  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }

  // Strip fragments and raw query values so signed tokens/keys never enter snapshots.
  const normalizedPathname = parsed.pathname.replace(/\/{2,}/g, "/") || "/";
  const canonical = `https://${host}${normalizedPathname}`;
  if (canonical.length > MAX_CANONICAL_URL_LENGTH) return null;
  return canonical;
};

export const buildX402RouteKey = (input: {
  canonicalUrl: string;
  method: string;
  scheme: string;
  chainId: number;
  asset: string;
  offerIdentity?: string;
}): string => {
  const normalized = [
    input.method.trim().toUpperCase(),
    input.canonicalUrl.trim(),
    input.scheme.trim().toLowerCase(),
    String(input.chainId),
    input.asset.trim().toUpperCase(),
    (input.offerIdentity ?? "default").trim().toLowerCase(),
  ].join("|");
  return `x402_${createHash("sha256").update(normalized).digest("hex").slice(0, 32)}`;
};

const normalizeEvmAddressLower = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) return null;
  try {
    return getAddress(trimmed as Address).toLowerCase();
  } catch {
    return null;
  }
};

const normalizePositiveAtomicString = (raw: unknown): string | null => {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw <= 0) return null;
    return String(raw);
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed) || trimmed.length > 78) return null;
  const normalized = trimmed.replace(/^0+/, "");
  if (!normalized) return null;
  return normalized;
};

const resolveBaseNetwork = (
  rawNetwork: unknown,
  version: X402ProtocolVersion,
): { chainId: number; networkLabel: string } | null => {
  if (typeof rawNetwork !== "string") return null;
  const norm = rawNetwork.trim().toLowerCase();
  if (norm === "base" || norm === "base-mainnet" || norm === BASE_MAINNET_CAIP2) {
    return {
      chainId: BASE_MAINNET_CHAIN_ID,
      networkLabel: version === 2 ? BASE_MAINNET_CAIP2 : "base",
    };
  }
  return null;
};

const isBaseUsdcAsset = (rawAsset: unknown): { asset: "USDC"; assetAddress: string } | null => {
  if (typeof rawAsset !== "string") return null;
  const trimmed = rawAsset.trim();
  if (trimmed.toUpperCase() === "USDC") {
    return { asset: "USDC", assetAddress: BASE_USDC_ADDRESS };
  }
  const addr = normalizeEvmAddressLower(trimmed);
  if (addr === BASE_USDC_ADDRESS) {
    return { asset: "USDC", assetAddress: BASE_USDC_ADDRESS };
  }
  return null;
};

const sanitizeDescription = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_DESCRIPTION_LENGTH);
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

const computeOfferDigest = (input: {
  x402Version: X402ProtocolVersion;
  canonicalUrl: string;
  method: string;
  scheme: string;
  chainId: number;
  assetAddress: string;
  payTo: string;
  priceAtomic: string;
}): string => {
  const material = JSON.stringify(input);
  return `0x${createHash("sha256").update(material).digest("hex")}`;
};

type RawOfferRecord = Record<string, unknown>;

const parseSingleAcceptEntry = (
  entry: RawOfferRecord,
  version: X402ProtocolVersion,
  expectedCanonicalUrl: string,
  method: "GET" | "POST",
  topLevelResource?: unknown,
  topLevelResourceDescription?: unknown,
): ParsedX402ChallengeOffer | null => {
  const schemeRaw = typeof entry.scheme === "string" ? entry.scheme.trim().toLowerCase() : "";
  if (schemeRaw !== "exact") return null;

  const net = resolveBaseNetwork(entry.network, version);
  if (!net) return null;

  const assetInfo = isBaseUsdcAsset(entry.asset ?? BASE_USDC_ADDRESS);
  if (!assetInfo) return null;

  const payTo = normalizeEvmAddressLower(entry.payTo);
  if (!payTo) return null;

  const priceAtomic = normalizePositiveAtomicString(
    version === 2 ? (entry.amount ?? entry.maxAmountRequired) : entry.maxAmountRequired,
  );
  if (!priceAtomic) return null;

  const rawResource =
    typeof entry.resource === "string"
      ? entry.resource
      : typeof topLevelResource === "string"
        ? topLevelResource
        : null;

  if (rawResource) {
    const offerCanonical = canonicalizeX402ResourceUrl(rawResource);
    if (offerCanonical && new URL(offerCanonical).hostname !== new URL(expectedCanonicalUrl).hostname) {
      // Reject cross-origin resource spoofing inside a 402 challenge
      return null;
    }
  }

  const maxTimeoutSeconds =
    typeof entry.maxTimeoutSeconds === "number" && Number.isFinite(entry.maxTimeoutSeconds) && entry.maxTimeoutSeconds > 0
      ? Math.min(86_400, Math.trunc(entry.maxTimeoutSeconds))
      : null;

  const offerIdentity = `${schemeRaw}:${net.chainId}:${assetInfo.asset}`;
  const challengeDigest = computeOfferDigest({
    x402Version: version,
    canonicalUrl: expectedCanonicalUrl,
    method,
    scheme: "exact",
    chainId: net.chainId,
    assetAddress: assetInfo.assetAddress,
    payTo,
    priceAtomic,
  });

  return {
    x402Version: version,
    scheme: "exact",
    chainId: net.chainId,
    networkLabel: net.networkLabel,
    asset: assetInfo.asset,
    assetAddress: assetInfo.assetAddress,
    payTo,
    priceAtomic,
    maxTimeoutSeconds,
    canonicalUrl: expectedCanonicalUrl,
    method,
    offerIdentity,
    challengeDigest,
    description:
      sanitizeDescription(entry.description) ?? sanitizeDescription(topLevelResourceDescription),
  };
};

export type ParseX402ResponseResult =
  | { ok: true; offers: ParsedX402ChallengeOffer[]; primaryOffer: ParsedX402ChallengeOffer }
  | { ok: false; errorCode: string };

export const parseX402ChallengeFromResponse = (input: {
  canonicalUrl: string;
  method?: "GET" | "POST";
  statusCode: number;
  headers: Record<string, string | undefined>;
  bodyText: string;
}): ParseX402ResponseResult => {
  if (input.statusCode !== 402) {
    return { ok: false, errorCode: `NON_402_STATUS_${input.statusCode}` };
  }

  const method = input.method ?? "GET";
  const canonicalUrl = canonicalizeX402ResourceUrl(input.canonicalUrl);
  if (!canonicalUrl) {
    return { ok: false, errorCode: "INVALID_CANONICAL_URL" };
  }

  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers)) {
    if (typeof v === "string" && v.trim()) {
      lowerHeaders[k.toLowerCase()] = v.trim();
    }
  }

  const paymentRequiredHeader = lowerHeaders["payment-required"];
  let v2Envelope: Record<string, unknown> | null = null;
  if (paymentRequiredHeader) {
    try {
      const decoded = decodeBase64Flexible(paymentRequiredHeader);
      if (decoded === null) {
        return { ok: false, errorCode: "MALFORMED_V2_HEADER" };
      }
      const parsed = JSON.parse(decoded);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        v2Envelope = parsed as Record<string, unknown>;
      } else {
        return { ok: false, errorCode: "MALFORMED_V2_HEADER" };
      }
    } catch {
      return { ok: false, errorCode: "MALFORMED_V2_HEADER" };
    }
  }

  let v1Envelope: Record<string, unknown> | null = null;
  const trimmedBody = input.bodyText.trim();
  if (trimmedBody.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmedBody);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray((parsed as Record<string, unknown>).accepts)) {
        v1Envelope = parsed as Record<string, unknown>;
      }
    } catch {
      if (!v2Envelope) {
        return { ok: false, errorCode: "MALFORMED_402_JSON_BODY" };
      }
    }
  }

  if (!v1Envelope && !v2Envelope) {
    return { ok: false, errorCode: "MISSING_X402_ENVELOPE" };
  }

  const parseEnvelopeOffers = (
    envelope: Record<string, unknown>,
    defaultVersion: X402ProtocolVersion,
  ): ParsedX402ChallengeOffer[] | null => {
    const rawVersion = envelope.x402Version;
    const version: X402ProtocolVersion =
      rawVersion === 2 ? 2 : rawVersion === 1 ? 1 : defaultVersion;
    const accepts = envelope.accepts;
    if (!Array.isArray(accepts) || accepts.length === 0 || accepts.length > 16) {
      return null;
    }
    const topResourceObj =
      typeof envelope.resource === "object" &&
      envelope.resource !== null &&
      !Array.isArray(envelope.resource)
        ? (envelope.resource as { url?: unknown; description?: unknown })
        : null;
    const topResource = topResourceObj && "url" in topResourceObj ? topResourceObj.url : envelope.resource;
    const topResourceDescription = topResourceObj?.description;

    const offers: ParsedX402ChallengeOffer[] = [];
    for (const item of accepts) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const offer = parseSingleAcceptEntry(
        item as RawOfferRecord,
        version,
        canonicalUrl,
        method,
        topResource,
        topResourceDescription,
      );
      if (offer) offers.push(offer);
    }
    return offers;
  };

  const v2Offers = v2Envelope ? parseEnvelopeOffers(v2Envelope, 2) : null;
  const v1Offers = v1Envelope ? parseEnvelopeOffers(v1Envelope, 1) : null;

  // Reject conflicting envelopes when both header and body advertise incompatible Base USDC exact terms
  if (v2Offers && v2Offers.length > 0 && v1Offers && v1Offers.length > 0) {
    const a = v2Offers[0];
    const b = v1Offers[0];
    if (a.payTo !== b.payTo || a.priceAtomic !== b.priceAtomic || a.assetAddress !== b.assetAddress) {
      return { ok: false, errorCode: "CONFLICTING_V1_V2_ENVELOPES" };
    }
  }

  const resolvedOffers = (v2Offers && v2Offers.length > 0 ? v2Offers : v1Offers) ?? [];
  if (resolvedOffers.length === 0) {
    return { ok: false, errorCode: "NO_SUPPORTED_BASE_USDC_EXACT_OFFER" };
  }

  return {
    ok: true,
    offers: resolvedOffers,
    primaryOffer: resolvedOffers[0],
  };
};
