import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "./db";
import { withPrismaReadRetry } from "./prisma-read-retry";
import { ssrfSafeProbeHttps } from "./ssrf-safe-fetch";
import {
  buildX402RouteKey,
  canonicalizeX402ResourceUrl,
  parseX402ChallengeFromResponse,
} from "./x402-challenge-parser";
import { resolveGhostFeedSigningIdentity, signCanonicalPayload } from "./x402-feed-signing";
import {
  invalidateStaticRouteFeedCache,
  STATIC_FEED_RELATIVE_PATH,
} from "./x402-route-feed-artifact";
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_USDC_ADDRESS,
  GHOST_ROUTE_FEED_SCHEMA_VERSION,
  type GhostRouteFeedArtifact,
  type GhostRouteFeedEntry,
  type GhostRouteFeedPayload,
  type RouteHealthStatus,
  type X402ProtocolVersion,
} from "./x402-route-feed-types";

const CDP_DISCOVERY_CATALOG_BASE_URL =
  "https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources";
const CDP_DISCOVERY_PAGE_LIMIT = 100;
const CDP_DISCOVERY_OFFSETS = [0, 100] as const;
const NOMINATED_ROUTES_RELATIVE_PATH = "data/nominated-x402-routes.json";
const MAX_TOTAL_ROUTES = 200;
const OBSERVATION_RETENTION_DAYS = 30;
const PRUNE_BATCH_SIZE = 500;
const MIN_SAMPLES_FOR_MEDIAN_7D = 3;
const PAYEE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const FEED_VALIDITY_SECONDS = 36 * 60 * 60; // 36 hours (tolerates GitHub Actions public cron jitter)
const LEASE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PROBE_CONCURRENCY = 6;

type CandidateSeedRoute = {
  canonicalUrl: string;
  method: "GET" | "POST";
  discoverySource: "CDP_CATALOG" | "ERC8004_CARD" | "MANUAL";
  agentId: string | null;
  title: string | null;
  description: string | null;
  scoreHint: number;
};

const extractMethodFromBazaarItem = (item: Record<string, unknown>): string => {
  try {
    const ext = item.extensions as Record<string, unknown> | undefined;
    const bazaar = ext?.bazaar as Record<string, unknown> | undefined;
    const info = bazaar?.info as Record<string, unknown> | undefined;
    const input = info?.input;
    if (input && typeof input === "object" && !Array.isArray(input)) {
      const m = (input as Record<string, unknown>).method;
      if (typeof m === "string" && m.trim()) return m.trim().toUpperCase();
    }
  } catch {
    // ignore
  }
  return "GET";
};

const loadManualNominatedSeedCandidates = (): CandidateSeedRoute[] => {
  const fullPath = path.join(process.cwd(), NOMINATED_ROUTES_RELATIVE_PATH);
  if (!existsSync(fullPath)) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(fullPath, "utf8")) as unknown;
  } catch {
    return [];
  }

  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { routes?: unknown }).routes)) {
    return [];
  }

  const candidates: CandidateSeedRoute[] = [];
  const seenMethodUrls = new Set<string>();

  for (const rawEntry of (parsed as { routes: unknown[] }).routes) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const rec = rawEntry as Record<string, unknown>;
    const rawUrl =
      typeof rec.url === "string"
        ? rec.url
        : typeof rec.canonicalUrl === "string"
          ? rec.canonicalUrl
          : "";
    const canonicalUrl = canonicalizeX402ResourceUrl(rawUrl);
    if (!canonicalUrl) continue;

    const rawMethod = typeof rec.method === "string" ? rec.method.trim().toUpperCase() : "GET";
    if (rawMethod !== "GET" && rawMethod !== "POST") continue;
    const method: "GET" | "POST" = rawMethod;

    const dedupeKey = `${method}:${canonicalUrl.toLowerCase()}`;
    if (seenMethodUrls.has(dedupeKey)) continue;
    seenMethodUrls.add(dedupeKey);

    const rawTitle =
      typeof rec.title === "string" && rec.title.trim()
        ? rec.title.trim().slice(0, 120)
        : new URL(canonicalUrl).hostname;
    const rawDesc =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.replace(/\s+/g, " ").trim().slice(0, 220)
        : null;

    candidates.push({
      canonicalUrl,
      method,
      discoverySource: "MANUAL",
      agentId: null,
      title: rawTitle,
      description: rawDesc,
      scoreHint: Number.MAX_SAFE_INTEGER,
    });
  }

  return candidates;
};

const fetchCdpSeedCandidates = async (): Promise<CandidateSeedRoute[]> => {
  const candidates: CandidateSeedRoute[] = [];
  const seenMethodUrls = new Set<string>();

  for (const offset of CDP_DISCOVERY_OFFSETS) {
    const pageUrl = `${CDP_DISCOVERY_CATALOG_BASE_URL}?limit=${CDP_DISCOVERY_PAGE_LIMIT}&offset=${offset}`;
    const res = await ssrfSafeProbeHttps({
      url: pageUrl,
      method: "GET",
      timeoutMs: 8_000,
      maxBytes: 1024 * 1024,
      acceptHeader: "application/json",
    });
    if (!res.ok || res.statusCode !== 200) break;

    let parsed: unknown;
    try {
      parsed = JSON.parse(res.bodyText);
    } catch {
      break;
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { items?: unknown }).items)) {
      break;
    }

    const items = (parsed as { items: unknown[] }).items;
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      if (item.type !== "http") continue;
      const extractedMethod = extractMethodFromBazaarItem(item);
      if (extractedMethod !== "GET" && extractedMethod !== "POST") continue;
      const method: "GET" | "POST" = extractedMethod;

      const rawResource = typeof item.resource === "string" ? item.resource : "";
      const canonicalUrl = canonicalizeX402ResourceUrl(rawResource);
      if (!canonicalUrl) continue;

      const dedupeKey = `${method}:${canonicalUrl.toLowerCase()}`;
      if (seenMethodUrls.has(dedupeKey)) continue;

      const accepts = Array.isArray(item.accepts) ? item.accepts : [];
      const hasBaseUsdcExact = accepts.some((acc) => {
        if (!acc || typeof acc !== "object") return false;
        const rec = acc as Record<string, unknown>;
        const scheme = typeof rec.scheme === "string" ? rec.scheme.trim().toLowerCase() : "";
        const net = typeof rec.network === "string" ? rec.network.trim().toLowerCase() : "";
        const asset = typeof rec.asset === "string" ? rec.asset.trim().toLowerCase() : "";
        return (
          scheme === "exact" &&
          (net === "base" || net === "eip155:8453") &&
          (asset === "usdc" || asset === BASE_USDC_ADDRESS)
        );
      });
      if (!hasBaseUsdcExact) continue;

      seenMethodUrls.add(dedupeKey);
      const quality = (item.quality as Record<string, unknown> | undefined) ?? {};
      const uniquePayers =
        typeof quality.l30DaysUniquePayers === "number" ? quality.l30DaysUniquePayers : 0;
      const totalCalls =
        typeof quality.l30DaysTotalCalls === "number" ? quality.l30DaysTotalCalls : 0;

      const rawTitle =
        typeof item.serviceName === "string" && item.serviceName.trim()
          ? item.serviceName.trim().slice(0, 120)
          : new URL(canonicalUrl).hostname;
      const rawDesc =
        typeof item.description === "string" && item.description.trim()
          ? item.description.replace(/\s+/g, " ").trim().slice(0, 220)
          : null;

      candidates.push({
        canonicalUrl,
        method,
        discoverySource: "CDP_CATALOG",
        agentId: null,
        title: rawTitle,
        description: rawDesc,
        scoreHint: uniquePayers * 10 + totalCalls,
      });
    }

    if (items.length < CDP_DISCOVERY_PAGE_LIMIT) break;
  }

  candidates.sort((a, b) => b.scoreHint - a.scoreHint);
  return candidates;
};

const computeMedianAtomic = (values: string[]): bigint | null => {
  const parsed = values
    .filter((v) => /^\d+$/.test(v))
    .map((v) => BigInt(v))
    .filter((v) => v > 0n)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (parsed.length < MIN_SAMPLES_FOR_MEDIAN_7D) return null;
  const mid = Math.floor(parsed.length / 2);
  if (parsed.length % 2 === 1) return parsed[mid];
  return (parsed[mid - 1] + parsed[mid]) / 2n;
};

const runBoundedConcurrency = async <TInput, TOutput>(
  items: TInput[],
  concurrency: number,
  worker: (item: TInput) => Promise<TOutput>,
): Promise<TOutput[]> => {
  const results: TOutput[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
};

export type ResolvePayToFirstSeenInput = {
  currentPayTo: string | null;
  payToRotatedAt: Date | null;
  createdAt: Date;
  earliestUnprunedObsAt: Date | null;
  retentionFloor: Date;
};

/**
 * Resolves the true first-seen timestamp of a route's current `payTo` wallet
 * without being artificially capped at 7 days by `X402RouteObservation` pruning.
 */
export const resolvePayToFirstSeenDate = (input: ResolvePayToFirstSeenInput): Date | null => {
  if (!input.currentPayTo) return null;
  if (input.payToRotatedAt) return input.payToRotatedAt;

  if (input.createdAt.getTime() >= input.retentionFloor.getTime()) {
    return input.earliestUnprunedObsAt ?? input.createdAt;
  }

  const recentComeOnlineThresholdMs = input.retentionFloor.getTime() + 24 * 60 * 60 * 1000;
  if (
    input.earliestUnprunedObsAt &&
    input.earliestUnprunedObsAt.getTime() > recentComeOnlineThresholdMs
  ) {
    return input.earliestUnprunedObsAt;
  }

  return input.createdAt;
};

export type SamplerRunSummary = {
  skippedByLease: boolean;
  sequence: number;
  probedRoutes: number;
  valid402Count: number;
  payeeRotatedCount: number;
  priceSpikeCount: number;
  prunedObservations: number;
  staticFeedPath: string;
  issuedAt: string;
  expiresAt: string;
};

export const runX402RouteSamplerBatch = async (options?: {
  allowDevSigningKey?: boolean;
  leaseOwner?: string;
}): Promise<SamplerRunSummary> => {
  const signingIdentity = resolveGhostFeedSigningIdentity({
    allowDevFallback: options?.allowDevSigningKey ?? false,
  });

  const now = new Date();
  const nowMs = now.getTime();
  const leaseOwner = options?.leaseOwner ?? `sampler-${process.pid}-${nowMs}`;
  const hourWindow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), 0, 0, 0));

  // 1. Short initial read + lease check + manual & CDP discovery outside DB
  const manualSeeds = loadManualNominatedSeedCandidates();
  const cdpSeeds = await fetchCdpSeedCandidates();
  const allCandidateSeeds: CandidateSeedRoute[] = [...manualSeeds, ...cdpSeeds];

  const existingState = await withPrismaReadRetry("sampler.readFeedState", () =>
    prisma.x402RouteFeedState.findUnique({ where: { id: "singleton" } }),
  );
  if (
    existingState?.leaseExpiresAt &&
    existingState.leaseExpiresAt.getTime() > nowMs &&
    existingState.leaseOwner &&
    existingState.leaseOwner !== leaseOwner
  ) {
    return {
      skippedByLease: true,
      sequence: existingState.sequence,
      probedRoutes: 0,
      valid402Count: 0,
      payeeRotatedCount: 0,
      priceSpikeCount: 0,
      prunedObservations: 0,
      staticFeedPath: STATIC_FEED_RELATIVE_PATH,
      issuedAt: existingState.issuedAt?.toISOString() ?? now.toISOString(),
      expiresAt: existingState.expiresAt?.toISOString() ?? now.toISOString(),
    };
  }

  await prisma.x402RouteFeedState.upsert({
    where: { id: "singleton" },
    create: {
      id: "singleton",
      sequence: 0,
      keyId: signingIdentity.keyId,
      issuerAddress: signingIdentity.issuerAddress,
      leaseOwner,
      leaseExpiresAt: new Date(nowMs + LEASE_TTL_MS),
    },
    update: {
      leaseOwner,
      leaseExpiresAt: new Date(nowMs + LEASE_TTL_MS),
    },
  });

  try {
    const monitoredRoutes = await prisma.monitoredX402Route.findMany({
      where: { isActive: true },
      orderBy: [{ lastValidObservationAt: "desc" }, { createdAt: "asc" }],
      take: MAX_TOTAL_ROUTES,
    });

    // Seed up to MAX_TOTAL_ROUTES from manual nominations + paginated CDP discovery catalog if room remains
    if (monitoredRoutes.length < MAX_TOTAL_ROUTES) {
      const existingAllRouteKeys = await prisma.monitoredX402Route.findMany({
        select: { routeKey: true },
      });
      const existingKeys = new Set(existingAllRouteKeys.map((r) => r.routeKey));
      const existingMethodUrls = new Set(
        monitoredRoutes.map((r) => `${r.method.toUpperCase()}:${r.canonicalUrl.toLowerCase()}`),
      );

      for (const seed of allCandidateSeeds) {
        if (monitoredRoutes.length >= MAX_TOTAL_ROUTES) break;
        const methodUrlKey = `${seed.method}:${seed.canonicalUrl.toLowerCase()}`;
        if (existingMethodUrls.has(methodUrlKey)) continue;
        const routeKey = buildX402RouteKey({
          canonicalUrl: seed.canonicalUrl,
          method: seed.method,
          scheme: "exact",
          chainId: BASE_MAINNET_CHAIN_ID,
          asset: "USDC",
          offerIdentity: "exact:8453:USDC",
        });
        if (existingKeys.has(routeKey)) continue;

        const created = await prisma.monitoredX402Route.create({
          data: {
            routeKey,
            canonicalUrl: seed.canonicalUrl,
            method: seed.method,
            scheme: "exact",
            x402Version: 2,
            chainId: BASE_MAINNET_CHAIN_ID,
            networkLabel: "eip155:8453",
            asset: "USDC",
            assetAddress: BASE_USDC_ADDRESS,
            offerIdentity: "exact:8453:USDC",
            discoverySource: seed.discoverySource,
            agentId: null,
            title: seed.title,
            description: seed.description,
            isActive: true,
          },
        });
        monitoredRoutes.push(created);
        existingKeys.add(routeKey);
        existingMethodUrls.add(methodUrlKey);
      }
    }

    // Disconnect / keep DB quiet while executing all outbound network probes
    await prisma.$disconnect();

    const probeResults = await runBoundedConcurrency(
      monitoredRoutes,
      PROBE_CONCURRENCY,
      async (route) => {
        const routeMethod: "GET" | "POST" =
          route.method.trim().toUpperCase() === "POST" ? "POST" : "GET";
        const probe = await ssrfSafeProbeHttps({
          url: route.canonicalUrl,
          method: routeMethod,
          timeoutMs: 5_000,
          maxBytes: 64 * 1024,
          acceptHeader: "application/json",
        });
        const attemptedAt = new Date();
        if (!probe.ok) {
          return {
            route,
            attemptedAt,
            probeOk: false as const,
            httpStatus: null,
            latencyMs: probe.latencyMs,
            errorCode: probe.errorCode,
            parsedOffer: null,
          };
        }

        const parsed = parseX402ChallengeFromResponse({
          canonicalUrl: route.canonicalUrl,
          method: routeMethod,
          statusCode: probe.statusCode,
          headers: probe.headers,
          bodyText: probe.bodyText,
        });

        if (!parsed.ok) {
          return {
            route,
            attemptedAt,
            probeOk: false as const,
            httpStatus: probe.statusCode,
            latencyMs: probe.latencyMs,
            errorCode: parsed.errorCode,
            parsedOffer: null,
          };
        }

        return {
          route,
          attemptedAt,
          probeOk: true as const,
          httpStatus: probe.statusCode,
          latencyMs: probe.latencyMs,
          errorCode: null,
          parsedOffer: parsed.primaryOffer,
        };
      },
    );

    // 3. Re-open single short DB write window to persist observations, prune, and build signed feed
    const sevenDaysAgo = new Date(nowMs - 7 * 24 * 60 * 60 * 1000);
    const expiresAtObservation = new Date(nowMs + OBSERVATION_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    // Preload prior 7d valid observations for all probed routes in a single indexed batch query
    const monitoredRouteIds = probeResults.map((item) => item.route.id);
    const priorObsRows =
      monitoredRouteIds.length > 0
        ? await prisma.x402RouteObservation.findMany({
            where: {
              routeId: { in: monitoredRouteIds },
              ok: true,
              observedAt: { gte: sevenDaysAgo },
              hourWindow: { not: hourWindow },
            },
            select: { routeId: true, priceAtomic: true },
            orderBy: { observedAt: "desc" },
          })
        : [];
    const priorPricesByRouteId = new Map<string, string[]>();
    for (const obs of priorObsRows) {
      if (typeof obs.priceAtomic === "string" && /^\d+$/.test(obs.priceAtomic)) {
        const list = priorPricesByRouteId.get(obs.routeId);
        if (list) {
          if (list.length < 168) list.push(obs.priceAtomic);
        } else {
          priorPricesByRouteId.set(obs.routeId, [obs.priceAtomic]);
        }
      }
    }

    let valid402Count = 0;
    let payeeRotatedCount = 0;
    let priceSpikeCount = 0;

    for (const item of probeResults) {
      const { route, attemptedAt, probeOk, httpStatus, latencyMs, errorCode, parsedOffer } = item;

      const priorPrices = priorPricesByRouteId.get(route.id) ?? [];
      const medianBig = computeMedianAtomic(priorPrices);

      await prisma.x402RouteObservation.upsert({
        where: {
          routeId_hourWindow: {
            routeId: route.id,
            hourWindow,
          },
        },
        create: {
          routeId: route.id,
          hourWindow,
          observedAt: attemptedAt,
          expiresAt: expiresAtObservation,
          x402Version: parsedOffer?.x402Version ?? null,
          httpStatus,
          latencyMs,
          payTo: parsedOffer?.payTo ?? null,
          priceAtomic: parsedOffer?.priceAtomic ?? null,
          assetAddress: parsedOffer?.assetAddress ?? null,
          challengeDigest: parsedOffer?.challengeDigest ?? null,
          ok: probeOk,
          errorCode,
        },
        update: {
          observedAt: attemptedAt,
          expiresAt: expiresAtObservation,
          x402Version: parsedOffer?.x402Version ?? null,
          httpStatus,
          latencyMs,
          payTo: parsedOffer?.payTo ?? null,
          priceAtomic: parsedOffer?.priceAtomic ?? null,
          assetAddress: parsedOffer?.assetAddress ?? null,
          challengeDigest: parsedOffer?.challengeDigest ?? null,
          ok: probeOk,
          errorCode,
        },
      });

      if (!probeOk || !parsedOffer) {
        const nextHealth: RouteHealthStatus =
          httpStatus === 402 ? "INVALID_CHALLENGE" : "UNREACHABLE";
        await prisma.monitoredX402Route.update({
          where: { id: route.id },
          data: {
            healthStatus: nextHealth,
            lastHttpStatus: httpStatus,
            lastLatencyMs: latencyMs,
            lastErrorCode: errorCode,
            lastAttemptAt: attemptedAt,
            sampleCount7d: priorPrices.length,
            median7dPriceAtomic: medianBig?.toString() ?? null,
          },
        });
        continue;
      }

      valid402Count += 1;

      const prevPayTo = route.currentPayTo?.toLowerCase() ?? null;
      const nextPayTo = parsedOffer.payTo.toLowerCase();
      const payToChanged = Boolean(prevPayTo && prevPayTo !== nextPayTo);

      const payToRotatedAt = payToChanged ? attemptedAt : route.payToRotatedAt;
      const payToCooldownUntil = payToChanged
        ? new Date(attemptedAt.getTime() + PAYEE_COOLDOWN_MS)
        : route.payToCooldownUntil;
      const inPayToCooldown = Boolean(payToCooldownUntil && payToCooldownUntil.getTime() > attemptedAt.getTime());

      const currentPriceBig = BigInt(parsedOffer.priceAtomic);
      let priceDriftBps: number | null = null;
      let isPriceSpike = false;
      if (medianBig && medianBig > 0n) {
        const diffBps = Number(((currentPriceBig - medianBig) * 10_000n) / medianBig);
        priceDriftBps = Math.max(-10_000, Math.min(1_000_000, Math.trunc(diffBps)));
        if (currentPriceBig > medianBig * 5n) {
          isPriceSpike = true;
        }
      }

      let healthStatus: RouteHealthStatus = "OBSERVED_OK";
      if (payToChanged || inPayToCooldown) {
        healthStatus = "PAYEE_ROTATED";
        payeeRotatedCount += 1;
      } else if (isPriceSpike) {
        healthStatus = "PRICE_SPIKE";
        priceSpikeCount += 1;
      }

      await prisma.monitoredX402Route.update({
        where: { id: route.id },
        data: {
          x402Version: parsedOffer.x402Version,
          networkLabel: parsedOffer.networkLabel,
          assetAddress: parsedOffer.assetAddress,
          offerIdentity: parsedOffer.offerIdentity,
          agentId: route.agentId ?? null,
          description: route.description ?? parsedOffer.description,
          currentPayTo: nextPayTo,
          previousPayTo: payToChanged ? prevPayTo : route.previousPayTo,
          payToRotatedAt,
          payToCooldownUntil,
          latestPriceAtomic: parsedOffer.priceAtomic,
          median7dPriceAtomic: medianBig?.toString() ?? null,
          sampleCount7d: priorPrices.length + 1,
          priceDriftBps,
          priceSpikeDetectedAt: isPriceSpike ? attemptedAt : route.priceSpikeDetectedAt,
          healthStatus,
          lastHttpStatus: httpStatus,
          lastLatencyMs: latencyMs,
          lastErrorCode: null,
          lastAttemptAt: attemptedAt,
          lastValidObservationAt: attemptedAt,
        },
      });
    }

    // Bounded retention prune of expired observations
    const expiredRows = await prisma.x402RouteObservation.findMany({
      where: { expiresAt: { lt: now } },
      select: { id: true },
      take: PRUNE_BATCH_SIZE,
    });
    let prunedObservations = 0;
    if (expiredRows.length > 0) {
      const del = await prisma.x402RouteObservation.deleteMany({
        where: { id: { in: expiredRows.map((r) => r.id) } },
      });
      prunedObservations = del.count;
    }

    // Reload clean route table and compute 7d uptime & payTo tenure without schema migration
    const updatedRoutes = await prisma.monitoredX402Route.findMany({
      where: { isActive: true },
      orderBy: [{ lastValidObservationAt: "desc" }, { createdAt: "asc" }],
      take: MAX_TOTAL_ROUTES,
    });

    const updatedRouteIds = updatedRoutes.map((r) => r.id);
    const [obs7dGroups, payToFirstSeenGroups] =
      updatedRouteIds.length > 0
        ? await Promise.all([
            prisma.x402RouteObservation.groupBy({
              by: ["routeId", "ok"],
              where: {
                routeId: { in: updatedRouteIds },
                observedAt: { gte: sevenDaysAgo },
              },
              _count: { _all: true },
            }),
            prisma.x402RouteObservation.groupBy({
              by: ["routeId", "payTo"],
              where: {
                routeId: { in: updatedRouteIds },
                ok: true,
                payTo: { not: null },
              },
              _min: { observedAt: true },
            }),
          ])
        : [[], []];

    const attempts7dByRouteId = new Map<string, { ok: number; total: number }>();
    for (const group of obs7dGroups) {
      const current = attempts7dByRouteId.get(group.routeId) ?? { ok: 0, total: 0 };
      const count = group._count._all;
      current.total += count;
      if (group.ok) current.ok += count;
      attempts7dByRouteId.set(group.routeId, current);
    }

    const firstSeenByRouteAndPayTo = new Map<string, Date>();
    for (const group of payToFirstSeenGroups) {
      if (!group.payTo || !group._min.observedAt) continue;
      const key = `${group.routeId}:${group.payTo.toLowerCase()}`;
      const existing = firstSeenByRouteAndPayTo.get(key);
      if (!existing || group._min.observedAt.getTime() < existing.getTime()) {
        firstSeenByRouteAndPayTo.set(key, group._min.observedAt);
      }
    }

    const stateBeforeSign = await prisma.x402RouteFeedState.findUnique({ where: { id: "singleton" } });
    const nextSequence = (stateBeforeSign?.sequence ?? 0) + 1;
    const issuedAtDate = new Date();
    const expiresAtDate = new Date(issuedAtDate.getTime() + FEED_VALIDITY_SECONDS * 1000);

    const feedEntries: GhostRouteFeedEntry[] = updatedRoutes.map((r) => {
      const cooldownActive = Boolean(r.payToCooldownUntil && r.payToCooldownUntil.getTime() > issuedAtDate.getTime());
      const payToStatus: GhostRouteFeedEntry["payToStatus"] = !r.currentPayTo
        ? "UNOBSERVED"
        : r.healthStatus === "PAYEE_ROTATED" || cooldownActive
          ? "ROTATED"
          : "STABLE";

      const attempts = attempts7dByRouteId.get(r.id) ?? { ok: 0, total: 0 };
      const totalAttempts7d = attempts.total;
      const uptime7dPct =
        totalAttempts7d > 0 ? Math.round((attempts.ok / totalAttempts7d) * 1000) / 10 : null;
      const payToFirstSeenDate = resolvePayToFirstSeenDate({
        currentPayTo: r.currentPayTo,
        payToRotatedAt: r.payToRotatedAt,
        createdAt: r.createdAt,
        earliestUnprunedObsAt: r.currentPayTo
          ? (firstSeenByRouteAndPayTo.get(`${r.id}:${r.currentPayTo.toLowerCase()}`) ?? null)
          : null,
        retentionFloor: sevenDaysAgo,
      });

      return {
        routeKey: r.routeKey,
        canonicalUrl: r.canonicalUrl,
        method: r.method,
        scheme: r.scheme,
        x402Version: (r.x402Version === 2 ? 2 : 1) as X402ProtocolVersion,
        chainId: r.chainId,
        networkLabel: r.networkLabel,
        asset: r.asset,
        assetAddress: r.assetAddress,
        offerIdentity: r.offerIdentity,
        discoverySource: r.discoverySource,
        agentId: null,
        title: r.title,
        description: r.description,
        observedTermsLabel: "Observed Payment Terms",
        currentPayTo: r.currentPayTo,
        previousPayTo: r.previousPayTo,
        payToStatus,
        payToRotatedAt: r.payToRotatedAt?.toISOString() ?? null,
        payToCooldownUntil: r.payToCooldownUntil?.toISOString() ?? null,
        latestPriceAtomic: r.latestPriceAtomic,
        median7dPriceAtomic: r.median7dPriceAtomic,
        sampleCount7d: r.sampleCount7d,
        priceDriftBps: r.priceDriftBps,
        priceSpikeDetectedAt: r.priceSpikeDetectedAt?.toISOString() ?? null,
        healthStatus: r.healthStatus as RouteHealthStatus,
        lastHttpStatus: r.lastHttpStatus,
        lastLatencyMs: r.lastLatencyMs,
        lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null,
        lastValidObservationAt: r.lastValidObservationAt?.toISOString() ?? null,
        uptime7dPct,
        totalAttempts7d,
        payToFirstSeenAt: payToFirstSeenDate ? payToFirstSeenDate.toISOString() : null,
      };
    });

    const payload: GhostRouteFeedPayload = {
      schemaVersion: GHOST_ROUTE_FEED_SCHEMA_VERSION,
      issuerAddress: signingIdentity.issuerAddress,
      keyId: signingIdentity.keyId,
      sequence: nextSequence,
      issuedAt: issuedAtDate.toISOString(),
      expiresAt: expiresAtDate.toISOString(),
      chainId: BASE_MAINNET_CHAIN_ID,
      totalRoutes: feedEntries.length,
      liveObservedRoutes: feedEntries.filter(
        (e) => e.healthStatus === "OBSERVED_OK" || e.healthStatus === "PAYEE_ROTATED" || e.healthStatus === "PRICE_SPIKE",
      ).length,
      payeeRotatedRoutes: feedEntries.filter((e) => e.payToStatus === "ROTATED").length,
      priceSpikeRoutes: feedEntries.filter((e) => e.healthStatus === "PRICE_SPIKE").length,
      routes: feedEntries,
    };

    const verification = await signCanonicalPayload({
      payload: payload as unknown as Record<string, unknown>,
      privateKey: signingIdentity.privateKey,
    });

    const artifact: GhostRouteFeedArtifact = {
      payload,
      verification,
    };

    // Write static artifact atomically to public/feeds/ghost-route-feed-v1.json
    const outPath = path.join(process.cwd(), STATIC_FEED_RELATIVE_PATH);
    mkdirSync(path.dirname(outPath), { recursive: true });
    const tmpPath = `${outPath}.tmp.${process.pid}`;
    writeFileSync(tmpPath, JSON.stringify(artifact, null, 2), "utf8");
    renameSync(tmpPath, outPath);
    invalidateStaticRouteFeedCache();

    await prisma.x402RouteFeedState.update({
      where: { id: "singleton" },
      data: {
        sequence: nextSequence,
        keyId: signingIdentity.keyId,
        issuerAddress: signingIdentity.issuerAddress,
        issuedAt: issuedAtDate,
        expiresAt: expiresAtDate,
        artifactHash: verification.artifactHash,
        signature: verification.signature,
        leaseOwner: null,
        leaseExpiresAt: null,
      },
    });

    return {
      skippedByLease: false,
      sequence: nextSequence,
      probedRoutes: probeResults.length,
      valid402Count,
      payeeRotatedCount,
      priceSpikeCount,
      prunedObservations,
      staticFeedPath: STATIC_FEED_RELATIVE_PATH,
      issuedAt: issuedAtDate.toISOString(),
      expiresAt: expiresAtDate.toISOString(),
    };
  } catch (error) {
    await prisma.x402RouteFeedState
      .update({
        where: { id: "singleton" },
        data: { leaseOwner: null, leaseExpiresAt: null },
      })
      .catch(() => undefined);
    throw error;
  }
};
