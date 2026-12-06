import Link from "next/link";
import { notFound } from "next/navigation";
import Image from "next/image";
import { prisma } from "@/lib/db";
import { withPrismaReadRetry } from "@/lib/prisma-read-retry";
import { isSyntheticFixtureAgent } from "@/lib/synthetic-fixtures";
import { listAgentOfferings, type SerializedAgentOffering } from "@/lib/agent-offerings";
import { findActiveSnapshotScoreByAgentId } from "@/lib/leaderboard-snapshot";
import { loadPortableTrustProfileSummaryByAgentId } from "@/lib/trust-artifact-store";
import { loadStaticRouteFeedArtifact } from "@/lib/x402-route-feed-artifact";
import {
  formatDriftBps,
  formatRelativeIsoAge,
  formatRouteHostPath,
  formatUsdcAtomic,
  getHealthBadgeClassName,
  getPayToBadgeClassName,
  truncateHexAddress,
} from "@/lib/x402-format";

export const dynamic = "force-dynamic";

type AgentPageProps = {
  params: Promise<{ id: string }>;
};

type AgentSummary = {
  agentId: string;
  address: string;
  name: string;
  image: string | null;
  creator: string;
  owner: string;
  status: string;
  tier: "WHALE" | "ACTIVE" | "NEW" | "GHOST";
  txCount: number;
  reputation: number;
  rankScore: number;
  description: string | null;
};

type AgentSnapshotProfile = {
  agentId: string;
  agentAddress: string;
  name: string;
  image: string | null;
  creator: string;
  owner: string;
  status: string;
  tier: AgentSummary["tier"];
  txCount: number;
  reputation: number;
  rankScore: number;
  description: string | null;
};

const tierClassName: Record<AgentSummary["tier"], string> = {
  WHALE: "border-violet-400 bg-violet-500/20 text-violet-300",
  ACTIVE: "border-amber-400/40 bg-amber-500/20 text-amber-300",
  NEW: "border-slate-500/40 bg-slate-500/20 text-slate-300",
  GHOST: "border-slate-700/60 bg-slate-800/40 text-slate-500",
};

const toTitleCase = (value: string): string =>
  value
    .split(/[\s_]+/)
    .filter(Boolean)
    .map((segment) => segment[0].toUpperCase() + segment.slice(1).toLowerCase())
    .join(" ");

const truncateAddress = (address: string): string => `${address.slice(0, 6)}...${address.slice(-4)}`;
const buildErc8004ScanHref = (agentId: string): string =>
  `https://www.8004scan.io/agents/base/${encodeURIComponent(agentId)}`;

const formatRelativeTimeFromDate = (value: Date | null): string | null => {
  if (!value) return null;
  const deltaSeconds = Math.max(0, Math.floor((Date.now() - value.getTime()) / 1000));
  if (deltaSeconds < 60) return `${deltaSeconds}s ago`;
  if (deltaSeconds < 3600) return `${Math.floor(deltaSeconds / 60)}m ago`;
  if (deltaSeconds < 86400) return `${Math.floor(deltaSeconds / 3600)}h ago`;
  return `${Math.floor(deltaSeconds / 86400)}d ago`;
};

const isMissingAgentOfferingTableError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? (error as { code?: unknown }).code : null;
  if (code !== "P2021") return false;
  const message = "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return message.includes("AgentOffering");
};

const resolveAgentImageUrl = (raw: string | null | undefined): string | null => {
  const image = raw?.trim();
  if (!image) return null;
  if (image.startsWith("data:image/")) return image;
  if (image.startsWith("<svg")) {
    return `data:image/svg+xml;utf8,${encodeURIComponent(image)}`;
  }
  if (image.startsWith("ipfs://ipfs/")) {
    return `https://ipfs.io/ipfs/${image.slice("ipfs://ipfs/".length)}`;
  }
  if (image.startsWith("ipfs://")) {
    return `https://ipfs.io/ipfs/${image.slice("ipfs://".length)}`;
  }
  return image;
};

const normalizeAgentDescription = (description: string | null): string | null => {
  if (!description) return null;

  const cleaned = description.trim();
  if (!cleaned) return null;

  const fallbackRegistryMatch = cleaned.match(/^Fallback-indexed registry service\s+(\d+)\s+\(CreateService \+ ownerOf\)\.?$/i);
  if (fallbackRegistryMatch) {
    return `On-chain identity verified for Agent #${fallbackRegistryMatch[1]}. Additional profile metadata is syncing.`;
  }

  const fallbackErc8004Match = cleaned.match(/^Fallback-indexed ERC-8004 token\s+(\d+)\s+\(Transfer \+ ownerOf\)\.?$/i);
  if (fallbackErc8004Match) {
    return `On-chain identity verified for Agent #${fallbackErc8004Match[1]}. Additional profile metadata is syncing.`;
  }

  if (cleaned.toLowerCase().startsWith("fallback-indexed")) {
    return "On-chain identity verified. Additional profile metadata is syncing.";
  }

  return cleaned;
};

export default async function AgentProfilePage({ params }: AgentPageProps) {
  const { id } = await params;
  const agentId = decodeURIComponent(id).trim();

  if (!agentId) {
    notFound();
  }

  const snapshotProfile = await withPrismaReadRetry("agentProfile.snapshot", () =>
    findActiveSnapshotScoreByAgentId<AgentSnapshotProfile>(prisma, agentId, {
      select: {
        agentId: true,
        agentAddress: true,
        name: true,
        image: true,
        creator: true,
        owner: true,
        status: true,
        tier: true,
        txCount: true,
        reputation: true,
        rankScore: true,
        description: true,
      },
    }),
  );

  if (!snapshotProfile || isSyntheticFixtureAgent({ agentId: snapshotProfile.agentId, name: snapshotProfile.name })) {
    notFound();
  }

  let activeOfferings: SerializedAgentOffering[] = [];
  const [portableTrustSummary, staticFeed] = await Promise.all([
    loadPortableTrustProfileSummaryByAgentId(agentId),
    loadStaticRouteFeedArtifact(),
  ]);

  try {
    activeOfferings = await listAgentOfferings({ agentId, includeInactive: false });
  } catch (error) {
    if (!isMissingAgentOfferingTableError(error)) {
      throw error;
    }
  }

  const agent: AgentSummary = {
    agentId: snapshotProfile.agentId,
    address: snapshotProfile.agentAddress,
    name: snapshotProfile.name,
    image: snapshotProfile.image,
    creator: snapshotProfile.creator,
    owner: snapshotProfile.owner,
    status: snapshotProfile.status,
    tier: snapshotProfile.tier,
    txCount: snapshotProfile.txCount,
    reputation: snapshotProfile.reputation,
    rankScore: snapshotProfile.rankScore,
    description: snapshotProfile.description,
  };

  // Match observed x402 routes from the static signed feed artifact (zero extra DB queries)
  const observedRoutes = staticFeed.artifact.payload.routes.filter(
    (entry) => entry.agentId !== null && entry.agentId.toLowerCase() === agent.agentId.toLowerCase(),
  );

  const statusLabel = toTitleCase(agent.status);
  const ownerAddress = agent.owner ?? agent.creator;
  const agentDescription = normalizeAgentDescription(agent.description);
  const agentImageUrl = resolveAgentImageUrl(agent.image);
  const erc8004ScanHref = buildErc8004ScanHref(agent.agentId);
  const portableTrustIssuedAt = portableTrustSummary ? new Date(portableTrustSummary.issuedAt) : null;

  const sampleRouteUrl = observedRoutes[0]?.canonicalUrl ?? `https://example.com/api/agent/${agent.agentId}`;
  const inspectorHref = observedRoutes[0]
    ? `/dashboard?route=${encodeURIComponent(observedRoutes[0].canonicalUrl)}`
    : `/dashboard?route=${encodeURIComponent(agent.agentId)}`;

  const sdkGuardSnippet = `import { createGhostGuardedFetch } from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  walletClient, // viem WalletClient on Base (8453)
  mode: "enforce",
  maxTotalSpendAtomic: 50_000n, // $0.05 USDC ceiling
});

const res = await guardedFetch("${sampleRouteUrl}");`;

  const lookupCurlSnippet = observedRoutes[0]
    ? `curl "https://ghostprotocol.cc/api/trust/lookup?route=${encodeURIComponent(observedRoutes[0].canonicalUrl)}"`
    : `curl "https://ghostprotocol.cc/api/trust/lookup?q=${encodeURIComponent(agent.agentId)}"`;

  const getOfferingPricingPrimary = (offering: SerializedAgentOffering): string => {
    if (offering.canonicalPricing) return offering.canonicalPricing.primaryDisplay;
    if (offering.priceHint) return offering.priceHint;
    if (offering.rail === "X402") return "See live x402 payment requirement";
    if (offering.rail === "GHOSTWIRE") return "Quoted per job scope";
    return "Merchant guidance only";
  };
  const getOfferingPricingLabel = (offering: SerializedAgentOffering): string =>
    offering.canonicalPricing ? "Canonical Price" : "Merchant Guidance";

  return (
    <main className="min-h-screen font-mono text-neutral-400 bg-neutral-950 [background-image:none] max-w-7xl mx-auto border-l border-r border-neutral-900">
      <div className="mx-auto max-w-5xl px-4 py-10 md:px-8">
        <div className="mb-6 flex items-center justify-between gap-3">
          <h1 className="text-sm uppercase tracking-[0.18em] text-white font-bold">{"// AGENT PROFILE"}</h1>
          <div className="flex items-center gap-2">
            <Link
              href="/dashboard"
              className="border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs uppercase tracking-[0.12em] text-neutral-300 transition hover:border-red-600 hover:text-red-500 font-bold"
            >
              {"//ROUTE_INSPECTOR"}
            </Link>
            <Link
              href="/rank?tab=registry"
              className="border border-white px-3 py-2 text-xs uppercase tracking-[0.12em] text-white transition hover:border-red-600 hover:bg-red-600 hover:text-white font-bold"
            >
              {"//BACK_TO_RANK"}
            </Link>
          </div>
        </div>

        {/* ERC-8004 Identity Card */}
        <section className="mb-6 border border-neutral-900 bg-neutral-950 p-6">
          <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-[300px_minmax(0,1fr)]">
            <div className="relative aspect-square w-full max-w-[300px] self-start overflow-hidden border border-neutral-800 bg-neutral-900">
              {agentImageUrl ? (
                <Image
                  src={agentImageUrl}
                  alt={`${agent.name || `Agent #${agent.agentId}`} avatar`}
                  fill
                  className="object-cover"
                  unoptimized
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-4xl font-bold text-neutral-600">
                  {(agent.name || "A").slice(0, 1).toUpperCase()}
                </div>
              )}
            </div>

            <div className="min-w-0 flex flex-col">
              <div className="mb-6 flex flex-wrap items-baseline gap-4">
                <h2 className="text-4xl font-black uppercase tracking-tight text-neutral-100">
                  {agent.name || `Agent #${agent.agentId}`}
                </h2>
                <div className="flex items-center gap-2">
                  <span className="text-red-600 font-bold text-sm tracking-widest">#{agent.agentId}</span>
                  <span className={`border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] font-bold ${tierClassName[agent.tier]}`}>
                    {agent.tier}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-0 border border-neutral-800 text-xs md:grid-cols-2 flex-1">
                <div className="border-b md:border-r border-neutral-800 bg-neutral-900 p-4 transition-colors hover:bg-neutral-800/70">
                  <p className="mb-2 uppercase tracking-[0.2em] text-neutral-500 font-bold text-[10px]">Creator Wallet</p>
                  <p className="text-neutral-200 font-mono text-sm" title={agent.creator}>
                    {truncateAddress(agent.creator)}
                  </p>
                </div>
                <div className="border-b border-neutral-800 bg-neutral-900 p-4 transition-colors hover:bg-neutral-800/70">
                  <p className="mb-2 uppercase tracking-[0.2em] text-neutral-500 font-bold text-[10px]">Owner Wallet</p>
                  <p className="text-neutral-200 font-mono text-sm" title={ownerAddress}>
                    {truncateAddress(ownerAddress)}
                  </p>
                </div>
                <div className="border-b md:border-r border-neutral-800 bg-neutral-900 p-4 transition-colors hover:bg-neutral-800/70">
                  <p className="mb-2 uppercase tracking-[0.2em] text-neutral-500 font-bold text-[10px]">Status</p>
                  <p className="text-neutral-200 font-mono text-sm uppercase">{statusLabel}</p>
                </div>
                <div className="border-b border-neutral-800 bg-neutral-900 p-4 transition-colors hover:bg-neutral-800/70">
                  <p className="mb-2 uppercase tracking-[0.2em] text-neutral-500 font-bold text-[10px]">Rank Score</p>
                  <p className="text-neutral-200 font-mono text-sm">{agent.rankScore.toFixed(2)}</p>
                </div>
                <div className="md:border-r border-neutral-800 bg-neutral-900 p-4 transition-colors hover:bg-neutral-800/70 md:border-b-0 border-b">
                  <p className="mb-2 uppercase tracking-[0.2em] text-neutral-500 font-bold text-[10px]">Reputation</p>
                  <p className="text-neutral-200 font-mono text-sm">{agent.reputation.toFixed(2)}</p>
                </div>
                <div className="bg-neutral-900 p-4 transition-colors hover:bg-neutral-800/70">
                  <p className="mb-2 uppercase tracking-[0.2em] text-neutral-500 font-bold text-[10px]">Transactions</p>
                  <p className="text-neutral-200 font-mono text-sm">{agent.txCount}</p>
                </div>
              </div>
            </div>
          </div>

          {agentDescription ? (
            <div className="mt-4 font-mono">
              <div className="border border-neutral-800 bg-neutral-900 p-3">
                <p className="text-sm text-neutral-400">{agentDescription}</p>
              </div>
              <a
                href={erc8004ScanHref}
                target="_blank"
                rel="noreferrer noopener"
                className="mt-3 inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.14em] text-neutral-500 transition hover:text-red-500"
              >
                {"//VIEW_ON_8004SCAN"}
                <span aria-hidden="true">↗</span>
              </a>
            </div>
          ) : null}
        </section>

        {/* Identity & Portable Trust Proof */}
        <section className="mb-6 border border-neutral-900 bg-neutral-950 p-6 space-y-4">
          <h3 className="text-sm uppercase tracking-[0.16em] text-neutral-100 font-bold">
            Identity & Portable Trust
          </h3>

          <div className="border border-neutral-800 bg-neutral-900 p-4">
            <p className="mb-2 text-xs uppercase tracking-[0.16em] text-neutral-500 font-bold">ERC-8004 Agent ID</p>
            <code className="block break-all text-lg text-neutral-200 font-mono">{agent.agentId}</code>
          </div>

          {portableTrustSummary ? (
            <div className="border border-neutral-800 bg-neutral-900 p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <p className="mb-2 text-xs uppercase tracking-[0.16em] text-neutral-500 font-bold">
                    Portable Trust (ghost-trust/v1)
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex border border-neutral-700 bg-neutral-950 px-2 py-1 text-[10px] uppercase tracking-[0.16em] text-neutral-300 font-bold">
                      {portableTrustSummary.evidenceClass}
                    </span>
                    {portableTrustSummary.measuredRails.map((rail) => (
                      <span
                        key={rail}
                        className="inline-flex border border-emerald-800/60 bg-emerald-950/20 px-2 py-1 text-[10px] uppercase tracking-[0.16em] text-emerald-300 font-bold"
                      >
                        {rail}
                      </span>
                    ))}
                  </div>
                  {portableTrustIssuedAt ? (
                    <p className="mt-2 text-xs text-neutral-500">
                      Issued {portableTrustIssuedAt.toLocaleString()} ({formatRelativeTimeFromDate(portableTrustIssuedAt)})
                    </p>
                  ) : null}
                </div>
                <Link
                  href={portableTrustSummary.trustUrl}
                  className="inline-flex items-center border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs uppercase tracking-[0.12em] text-neutral-300 transition hover:border-red-600 hover:text-red-500 font-bold"
                >
                  View Trust JSON
                </Link>
              </div>
            </div>
          ) : null}
        </section>

        {/* Observed x402 Routes (from static signed feed, zero extra DB queries) */}
        {observedRoutes.length > 0 ? (
          <section className="mb-6 border border-neutral-900 bg-neutral-950 p-6">
            <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <div>
                <h3 className="text-sm uppercase tracking-[0.16em] text-neutral-100 font-bold">
                  Observed x402 Routes
                </h3>
                <p className="mt-1 text-xs text-neutral-500">
                  Live HTTP 402 Observed Payment Terms matched from signed feed sequence #{staticFeed.artifact.payload.sequence}.
                </p>
              </div>
              <span className="text-[10px] uppercase tracking-[0.16em] text-neutral-600">
                {observedRoutes.length} {observedRoutes.length === 1 ? "ROUTE" : "ROUTES"}
              </span>
            </div>

            <div className="space-y-3">
              {observedRoutes.map((route) => {
                const { host, path } = formatRouteHostPath(route.canonicalUrl);
                const driftLabel = formatDriftBps(route.priceDriftBps);
                return (
                  <article key={route.routeKey} className="border border-neutral-800 bg-neutral-900 p-4 space-y-3">
                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-bold text-neutral-100">{route.title || host}</h4>
                          <span className="border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[10px] font-bold uppercase text-neutral-400">
                            {route.method}
                          </span>
                          <span className="border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[10px] uppercase text-neutral-500">
                            x402 v{route.x402Version}
                          </span>
                          <span
                            className={`border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${getHealthBadgeClassName(route.healthStatus)}`}
                          >
                            {route.healthStatus}
                            {route.healthStatus === "OBSERVED_OK" && route.lastLatencyMs != null
                              ? ` · ${route.lastLatencyMs}ms`
                              : ""}
                          </span>
                        </div>
                        <p className="mt-1 break-all text-xs text-neutral-400">
                          {host}
                          {path}
                        </p>
                      </div>
                      <Link
                        href={`/dashboard?route=${encodeURIComponent(route.canonicalUrl)}`}
                        className="shrink-0 inline-flex items-center border border-neutral-700 bg-neutral-950 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-neutral-200 transition hover:border-red-600 hover:bg-red-600 hover:text-white"
                      >
                        {"//INSPECT_ROUTE"}
                      </Link>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                      <div className="border border-neutral-800 bg-neutral-950 p-3">
                        <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                          Observed Payment Terms
                        </p>
                        <p className="mt-1.5 font-bold text-neutral-100">
                          {formatUsdcAtomic(route.latestPriceAtomic)}
                        </p>
                        {driftLabel ? <p className="mt-0.5 text-[10px] text-neutral-500">{driftLabel}</p> : null}
                      </div>
                      <div className="border border-neutral-800 bg-neutral-950 p-3">
                        <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                          PayTo Continuity
                        </p>
                        <div className="mt-1.5 flex items-center gap-2">
                          <span
                            className={`border px-1.5 py-0.5 text-[10px] font-bold uppercase ${getPayToBadgeClassName(route.payToStatus)}`}
                          >
                            {route.payToStatus}
                          </span>
                          <span className="text-neutral-300" title={route.currentPayTo ?? undefined}>
                            {truncateHexAddress(route.currentPayTo)}
                          </span>
                        </div>
                      </div>
                      <div className="border border-neutral-800 bg-neutral-950 p-3">
                        <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                          Last Observation
                        </p>
                        <p className="mt-1.5 text-neutral-300">
                          {formatRelativeIsoAge(route.lastValidObservationAt ?? route.lastAttemptAt)}
                        </p>
                        <p className="mt-0.5 text-[10px] text-neutral-600">
                          {route.sampleCount7d} probes (7d)
                        </p>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Pre-Flight Guard Quickstart */}
        <section className="border border-neutral-900 bg-neutral-950 p-6 space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h3 className="text-sm uppercase tracking-[0.16em] text-neutral-100 font-bold">
                Pre-Flight Guard Quickstart
              </h3>
              <p className="mt-1 text-xs text-neutral-400">
                Verify live x402 payment challenges against Ghost&apos;s signed route feed before your wallet signs USDC authorizations.
              </p>
            </div>
            <Link
              href={inspectorHref}
              className="shrink-0 inline-flex items-center border border-white px-3 py-2 text-xs uppercase tracking-[0.12em] text-white transition hover:border-red-600 hover:bg-red-600 font-bold"
            >
              {"//OPEN_ROUTE_INSPECTOR"}
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="border border-neutral-800 bg-neutral-900 p-4">
              <p className="mb-2 text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                @ghostgate/sdk/guard (Pre-Signing Guard)
              </p>
              <pre className="overflow-x-auto whitespace-pre-wrap border border-neutral-800 bg-neutral-950 p-3 text-xs text-neutral-200 font-mono">
                <code>{sdkGuardSnippet}</code>
              </pre>
            </div>
            <div className="border border-neutral-800 bg-neutral-900 p-4">
              <p className="mb-2 text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                Stateless Route Lookup (GET /api/trust/lookup)
              </p>
              <pre className="overflow-x-auto whitespace-pre-wrap border border-neutral-800 bg-neutral-950 p-3 text-xs text-neutral-200 font-mono">
                <code>{lookupCurlSnippet}</code>
              </pre>
              <p className="mt-3 text-[11px] text-neutral-500">
                Zero-DB static lookup backed by EIP-191 signed feed snapshots. Use{" "}
                <code className="text-neutral-300">GET /api/trust/feed</code> to cache and verify offline.
              </p>
            </div>
          </div>
        </section>

        {activeOfferings.length > 0 ? (
          <section className="mt-6 border border-neutral-900 bg-neutral-950 p-6">
            <div className="mb-4">
              <h3 className="text-sm uppercase tracking-[0.16em] text-neutral-100 font-bold">Published Offerings</h3>
              <p className="mt-2 text-sm text-neutral-400">
                Agent-authored service descriptions recorded on profile. Always verify live HTTP 402 payment challenges before signing.
              </p>
            </div>

            <div className="space-y-4">
              {activeOfferings.map((offering) => (
                <article key={offering.id} className="border border-neutral-800 bg-neutral-900 p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-lg uppercase tracking-[0.08em] text-neutral-100 font-bold">
                          {offering.title}
                        </h4>
                        <span className="border border-neutral-700 bg-neutral-950 px-2 py-1 text-[10px] uppercase tracking-[0.16em] text-neutral-400 font-bold">
                          {offering.rail === "EXPRESS" ? "LEGACY EXPRESS (RETIRED)" : offering.rail}
                        </span>
                      </div>
                      <p className="mt-3 text-sm text-neutral-400">{offering.description}</p>
                    </div>
                    <div className="border border-neutral-800 bg-neutral-950 px-3 py-3 lg:min-w-[16rem]">
                      <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                        {getOfferingPricingLabel(offering)}
                      </p>
                      <p className="mt-2 text-sm text-neutral-200 font-mono">
                        {getOfferingPricingPrimary(offering)}
                      </p>
                      {offering.etaHint ? (
                        <>
                          <p className="mt-3 text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">ETA</p>
                          <p className="mt-1 text-sm text-neutral-300">{offering.etaHint}</p>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="border border-neutral-800 bg-neutral-950 p-4">
                      <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">How to Request</p>
                      <pre className="mt-3 overflow-x-auto whitespace-pre-wrap border border-neutral-800 bg-neutral-950 px-3 py-3 text-sm text-neutral-200 font-mono">
                        <code>{offering.consumerCommand}</code>
                      </pre>
                    </div>
                    <div className="border border-neutral-800 bg-neutral-950 p-4">
                      <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                        {offering.targetLabel}
                      </p>
                      <p className="mt-3 break-all text-sm text-neutral-200 font-mono">{offering.targetRef}</p>
                      <p className="mt-2 text-xs text-neutral-500">{offering.targetDescription}</p>
                      <p className="mt-3 text-[11px] uppercase tracking-[0.16em] text-neutral-600 font-bold">
                        {offering.rail === "GHOSTWIRE"
                          ? "Escrowed via GhostWire (ERC-8183)"
                          : offering.rail === "X402"
                            ? "Observed via x402 Route Radar"
                            : "Legacy Express (Retired — 410)"}
                      </p>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}
