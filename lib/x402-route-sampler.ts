import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "./db";
import { withPrismaReadRetry } from "./prisma-read-retry";
import { ssrfSafeProbeHttps } from "./ssrf-safe-fetch";
import { SYNTHETIC_GATEWAY_CONFIG_EXCLUSION } from "./synthetic-fixtures";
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

const CDP_DISCOVERY_CATALOG_URL =
  "https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources?limit=60";
const MAX_TOTAL_ROUTES = 50;
const OBSERVATION_RETENTION_DAYS = 30;
const PRUNE_BATCH_SIZE = 500;
const MIN_SAMPLES_FOR_MEDIAN_7D = 3;
const PAYEE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const FEED_VALIDITY_SECONDS = 3 * 60 * 60; // 3 hours
const LEASE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PROBE_CONCURRENCY = 6;

type CandidateSeedRoute = {
  canonicalUrl: string;
  method: "GET";
  discoverySource: "CDP_CATALOG" | "ERC8004_CARD";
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

const fetchCdpSeedCandidates = async (): Promise<CandidateSeedRoute[]> => {
  const res = await ssrfSafeProbeHttps({
    url: CDP_DISCOVERY_CATALOG_URL,
    method: "GET",
    timeoutMs: 8_000,
    maxBytes: 768 * 1024,
    acceptHeader: "application/json",
  });
  if (!res.ok || res.statusCode !== 200) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(res.bodyText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { items?: unknown }).items)) {
    return [];
  }

  const candidates: CandidateSeedRoute[] = [];
  const seenUrls = new Set<string>();

  for (const rawItem of (parsed as { items: unknown[] }).items) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    if (item.type !== "http") continue;
    if (extractMethodFromBazaarItem(item) !== "GET") continue;

    const rawResource = typeof item.resource === "string" ? item.resource : "";
    const canonicalUrl = canonicalizeX402ResourceUrl(rawResource);
    if (!canonicalUrl || seenUrls.has(canonicalUrl.toLowerCase())) continue;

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

    seenUrls.add(canonicalUrl.toLowerCase());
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
      method: "GET",
      discoverySource: "CDP_CATALOG",
      agentId: null,
      title: rawTitle,
      description: rawDesc,
      scoreHint: uniquePayers * 10 + totalCalls,
    });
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

  // 1. Short initial read + lease check + CDP discovery outside DB
  const cdpSeeds = await fetchCdpSeedCandidates();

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

    // Seed up to MAX_TOTAL_ROUTES if room remains
    if (monitoredRoutes.length < MAX_TOTAL_ROUTES) {
      const gatewayConfigs = await prisma.agentGatewayConfig.findMany({
        where: {
          readinessStatus: "LIVE",
          ...SYNTHETIC_GATEWAY_CONFIG_EXCLUSION,
        },
        include: { agent: { select: { name: true, description: true } } },
        take: 10,
      });

      const erc8004Seeds: CandidateSeedRoute[] = [];
      for (const gw of gatewayConfigs) {
        const canonical = canonicalizeX402ResourceUrl(gw.endpointUrl);
        if (!canonical) continue;
        erc8004Seeds.push({
          canonicalUrl: canonical,
          method: "GET",
          discoverySource: "ERC8004_CARD",
          agentId: gw.agentId,
          title: gw.agent.name.slice(0, 120),
          description: gw.agent.description?.slice(0, 220) ?? null,
          scoreHint: 50_000,
        });
      }

      const existingKeys = new Set(monitoredRoutes.map((r) => r.routeKey));
      const existingUrls = new Set(monitoredRoutes.map((r) => r.canonicalUrl.toLowerCase()));
      const mergedSeeds = [...erc8004Seeds, ...cdpSeeds];

      for (const seed of mergedSeeds) {
        if (monitoredRoutes.length >= MAX_TOTAL_ROUTES) break;
        if (existingUrls.has(seed.canonicalUrl.toLowerCase())) continue;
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
            agentId: seed.agentId,
            title: seed.title,
            description: seed.description,
            isActive: true,
          },
        });
        monitoredRoutes.push(created);
        existingKeys.add(routeKey);
        existingUrls.add(seed.canonicalUrl.toLowerCase());
      }
    }

    // Disconnect / keep DB quiet while executing all outbound network probes
    await prisma.$disconnect();

    const probeResults = await runBoundedConcurrency(
      monitoredRoutes,
      PROBE_CONCURRENCY,
      async (route) => {
        const probe = await ssrfSafeProbeHttps({
          url: route.canonicalUrl,
          method: "GET",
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
          method: "GET",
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

    // Try matching payTo addresses to ERC-8004 agentIds purely as informational linkage
    const observedPayTos = Array.from(
      new Set(
        probeResults
          .map((r) => r.parsedOffer?.payTo)
          .filter((v): v is string => typeof v === "string" && v.length > 0),
      ),
    );
    const ownerAgentMap = new Map<string, string>();
    if (observedPayTos.length > 0) {
      const matchingAgents = await prisma.agent.findMany({
        where: { owner: { in: observedPayTos } },
        select: { owner: true, agentId: true },
        take: 100,
      });
      const counts = new Map<string, string[]>();
      for (const a of matchingAgents) {
        const k = a.owner.toLowerCase();
        const arr = counts.get(k) ?? [];
        arr.push(a.agentId);
        counts.set(k, arr);
      }
      // Only link when a payTo maps unambiguously to a single ERC-8004 agentId
      for (const [ownerAddr, ids] of counts.entries()) {
        if (ids.length === 1) ownerAgentMap.set(ownerAddr, ids[0]);
      }
    }

    let valid402Count = 0;
    let payeeRotatedCount = 0;
    let priceSpikeCount = 0;

    for (const item of probeResults) {
      const { route, attemptedAt, probeOk, httpStatus, latencyMs, errorCode, parsedOffer } = item;

      // Load prior 7d valid observations EXCLUDING current hourWindow
      const priorObs = await prisma.x402RouteObservation.findMany({
        where: {
          routeId: route.id,
          ok: true,
          observedAt: { gte: sevenDaysAgo },
          hourWindow: { not: hourWindow },
        },
        select: { priceAtomic: true },
        orderBy: { observedAt: "desc" },
        take: 168,
      });

      const priorPrices = priorObs
        .map((o) => o.priceAtomic)
        .filter((v): v is string => typeof v === "string" && /^\d+$/.test(v));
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
          agentId: route.agentId ?? ownerAgentMap.get(nextPayTo) ?? null,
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

    // Reload clean route table and build monotonic signed static artifact
    const updatedRoutes = await prisma.monitoredX402Route.findMany({
      where: { isActive: true },
      orderBy: [{ lastValidObservationAt: "desc" }, { createdAt: "asc" }],
      take: MAX_TOTAL_ROUTES,
    });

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
        agentId: r.agentId,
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
