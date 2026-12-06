"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { Bot, Copy, Crown, Radio, Search, ShieldAlert, SlidersHorizontal } from "lucide-react";
import TerminalHeader from "@/components/TerminalHeader";
import { isClaimedAgent } from "@/lib/agent-claim";
import type {
  GhostRouteFeedArtifact,
  GhostRouteFeedEntry,
  RouteHealthStatus,
} from "@/lib/x402-route-feed-types";
import {
  formatAgeSeconds,
  formatDriftBps,
  formatRelativeIsoAge,
  formatRouteHostPath,
  formatUsdcAtomic,
  getHealthBadgeClassName,
  getPayToBadgeClassName,
  truncateHexAddress,
} from "@/lib/x402-format";

type RankTab = "routes" | "registry";
type RouteStatusFilter = "ALL" | RouteHealthStatus;
type LeadTier = "WHALE" | "ACTIVE" | "NEW" | "GHOST";
type GatewayReadinessStatus = "UNCONFIGURED" | "CONFIGURED" | "LIVE" | "DEGRADED";
type TxMetricSource = "AGENT_ONCHAIN" | "USAGE_ACTIVITY_7D" | "OWNER_FALLBACK" | "CREATOR_FALLBACK" | "UNRESOLVED";
type CanonicalAddressSource = "OLAS_AGENT" | "ERC8004_RESOLVED" | "MANUAL_OVERRIDE" | "AGENT_ADDRESS" | "NONE";
type RankSortValue = "rank" | "volume";
type RailFilterValue = "X402" | "WIRE" | "HYBRID" | "UNPROVEN";
type TrustFilterValue = "available" | "missing";

type TrustFeedApiResponse = {
  ok: boolean;
  source: "remote_static" | "bundled_static" | "empty_bootstrap";
  isExpired: boolean;
  ageSeconds: number;
  artifact: GhostRouteFeedArtifact;
};

type ApiAgent = {
  rank?: number;
  address: string;
  agentId?: string;
  name: string;
  image?: string | null;
  creator: string;
  owner?: string;
  status: string;
  tier?: string;
  txCount?: number;
  txMetricSource?: TxMetricSource | string | null;
  metricSource?: TxMetricSource | string | null;
  onchainTxCountAgent?: number | null;
  onchainTxCountOwner?: number;
  usageAuthorizedCount7d?: number;
  canonicalOnchainAddress?: string | null;
  canonicalAddressSource?: CanonicalAddressSource | string | null;
  reputation?: number;
  rankScore?: number;
  yield?: number;
  expressYield?: number;
  wireYield?: number;
  uptime?: number;
  volume: string;
  score: number;
  gatewayReadinessStatus?: GatewayReadinessStatus | string | null;
  gatewayLastCanaryCheckedAt?: string | null;
  gatewayLastCanaryPassedAt?: string | null;
};

type ProcessedLead = {
  rank: number | null;
  agentId: string;
  displayName: string;
  imageUrl: string | null;
  owner: string;
  tier: LeadTier;
  txCount: number;
  txMetricSource: TxMetricSource;
  velocity: number;
  isClaimed: boolean;
  reputationScore: number;
  rankScore: number;
  wireYieldEth: number | null;
  uptimePct: number | null;
  gatewayReadinessStatus: GatewayReadinessStatus;
  gatewayLastCanaryCheckedAt: string | null;
  gatewayLastCanaryPassedAt: string | null;
};

type AgentApiResponse = {
  agents: ApiAgent[];
  totalAgents?: number;
  activatedAgents?: number;
  filteredTotal?: number;
  page?: number;
  limit?: number;
  totalPages?: number;
  lastSyncedBlock?: string | null;
  syncHealth?: string | null;
  syncAgeSeconds?: number | null;
  lastSyncedAt?: string | null;
};

const PAGE_SIZE = 250;
const SEARCH_DEBOUNCE_MS = 300;
const RAIL_FILTER_VALUES: RailFilterValue[] = ["X402", "WIRE", "HYBRID", "UNPROVEN"];
const READINESS_FILTER_VALUES: GatewayReadinessStatus[] = ["LIVE", "DEGRADED", "CONFIGURED", "UNCONFIGURED"];
const TRUST_FILTER_VALUES: TrustFilterValue[] = ["available", "missing"];
const ROUTE_STATUS_FILTERS: RouteStatusFilter[] = [
  "ALL",
  "OBSERVED_OK",
  "PAYEE_ROTATED",
  "PRICE_SPIKE",
  "UNREACHABLE",
  "INVALID_CHALLENGE",
];

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const isHexAddress = (value: string): boolean => /^0x[a-fA-F0-9]{40}$/.test(value);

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

const normalizeTxScore = (txCount: number, maxTxCount: number): number => {
  if (maxTxCount <= 0) return 0;
  const numerator = Math.log10(txCount + 1);
  const denominator = Math.log10(maxTxCount + 1);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0;
  return clamp(Math.round((numerator / denominator) * 100), 0, 100);
};

const roundToTwo = (value: number): number => Math.round(value * 100) / 100;
const formatYield = (yieldEth: number): string => `${yieldEth.toFixed(4)} ETH`;
const formatUptime = (uptimePct: number): string => `${uptimePct.toFixed(1)}%`;
const formatReputation = (score: number): string => (Number.isInteger(score) ? String(score) : score.toFixed(2));

const normalizeTxMetricSource = (raw: string | null | undefined): TxMetricSource => {
  if (raw === "AGENT_ONCHAIN") return raw;
  if (raw === "USAGE_ACTIVITY_7D") return raw;
  if (raw === "OWNER_FALLBACK") return raw;
  if (raw === "CREATOR_FALLBACK") return raw;
  return "UNRESOLVED";
};

const formatTxMetricSource = (source: TxMetricSource): string => {
  switch (source) {
    case "AGENT_ONCHAIN":
      return "source: agent txs";
    case "USAGE_ACTIVITY_7D":
      return "source: usage activity (7d)";
    case "OWNER_FALLBACK":
      return "source: owner wallet";
    case "CREATOR_FALLBACK":
      return "source: creator wallet";
    case "UNRESOLVED":
    default:
      return "source: unresolved";
  }
};

const formatBlockHeight = (rawBlock: string | null): string => {
  if (!rawBlock || !/^\d+$/.test(rawBlock)) return "--";
  return rawBlock.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

const formatSnapshotDate = (iso: string | null): string => {
  if (!iso) return "Archived Snapshot";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "Archived Snapshot";
  return new Date(parsed).toISOString().slice(0, 10);
};

const parseTxCount = (rawVolume: string): number => {
  const parsed = Number.parseInt(rawVolume, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(parsed, Number.MAX_SAFE_INTEGER);
};

const deriveAgentId = (agent: ApiAgent): string => {
  if (agent.agentId?.trim()) return agent.agentId.trim();
  const fromAddress = agent.address.match(/(?:service|agent)[:_-](\d+)/i)?.[1];
  if (fromAddress) return fromAddress;
  const fromName = agent.name.match(/(?:agent|service)\s*#?\s*(\d+)/i)?.[1];
  if (fromName) return fromName;
  if (isHexAddress(agent.address)) return agent.address.slice(2, 8).toUpperCase();
  return agent.name.trim().slice(0, 12).toUpperCase() || "UNKNOWN";
};

const normalizeDisplayName = (agent: ApiAgent, agentId: string): string => {
  const clean = agent.name.trim();
  return clean.length > 0 ? clean : `Agent #${agentId}`;
};

const getLeadTier = (txCount: number, isClaimed: boolean): LeadTier => {
  if (!isClaimed && txCount <= 0) return "GHOST";
  if (txCount > 500) return "WHALE";
  if (txCount > 50) return "ACTIVE";
  return "NEW";
};

const parseTier = (tier: string | undefined, txCount: number, isClaimed: boolean): LeadTier => {
  if (tier === "WHALE" || tier === "ACTIVE" || tier === "NEW" || tier === "GHOST") return tier;
  return getLeadTier(txCount, isClaimed);
};

const normalizeGatewayReadinessStatus = (value: string | null | undefined): GatewayReadinessStatus => {
  if (value === "UNCONFIGURED" || value === "CONFIGURED" || value === "LIVE" || value === "DEGRADED") {
    return value;
  }
  return "UNCONFIGURED";
};

const normalizeIsoTimestamp = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? trimmed : null;
};

const getGatewayReadinessChipClassName = (status: GatewayReadinessStatus): string => {
  switch (status) {
    case "LIVE":
      return "border-emerald-900/40 bg-emerald-950/10 text-emerald-300";
    case "DEGRADED":
      return "border-rose-900/40 bg-rose-950/10 text-rose-300";
    case "CONFIGURED":
      return "border-amber-900/40 bg-amber-950/10 text-amber-300";
    case "UNCONFIGURED":
    default:
      return "border-neutral-800 bg-neutral-950 text-neutral-500";
  }
};

const buildLeadsFromApi = (agents: ApiAgent[]): ProcessedLead[] => {
  const maxTxCount = Math.max(
    0,
    ...agents.map((agent) =>
      typeof agent.txCount === "number" && Number.isFinite(agent.txCount)
        ? Math.max(0, Math.trunc(agent.txCount))
        : parseTxCount(agent.volume),
    ),
  );

  return agents.map((agent) => {
    const txCount =
      typeof agent.txCount === "number" && Number.isFinite(agent.txCount)
        ? Math.max(0, Math.trunc(agent.txCount))
        : parseTxCount(agent.volume);
    const velocity = normalizeTxScore(txCount, maxTxCount);
    const rawReputation =
      typeof agent.reputation === "number" && Number.isFinite(agent.reputation)
        ? clamp(agent.reputation, 0, 100)
        : typeof agent.score === "number" && Number.isFinite(agent.score)
          ? clamp(agent.score, 0, 100)
          : 0;
    const rawExpressYield =
      typeof agent.expressYield === "number" && Number.isFinite(agent.expressYield)
        ? Math.max(0, agent.expressYield)
        : typeof agent.yield === "number" && Number.isFinite(agent.yield)
          ? Math.max(0, agent.yield)
          : 0;
    const rawWireYield =
      typeof agent.wireYield === "number" && Number.isFinite(agent.wireYield) ? Math.max(0, agent.wireYield) : 0;
    const rawUptime = typeof agent.uptime === "number" && Number.isFinite(agent.uptime) ? clamp(agent.uptime, 0, 100) : 0;
    const isClaimed = isClaimedAgent({
      status: agent.status,
      tier: agent.tier,
      yieldValue: rawExpressYield,
      uptimeValue: rawUptime,
      usageAuthorizedCount7dValue:
        typeof agent.usageAuthorizedCount7d === "number" && Number.isFinite(agent.usageAuthorizedCount7d)
          ? Math.max(0, Math.trunc(agent.usageAuthorizedCount7d))
          : 0,
      wireYieldValue: rawWireYield,
    });
    const rankScore =
      typeof agent.rankScore === "number" && Number.isFinite(agent.rankScore)
        ? clamp(agent.rankScore, 0, 100)
        : roundToTwo(rawReputation * 0.7 + velocity * 0.3);
    const txMetricSource = normalizeTxMetricSource(
      typeof agent.metricSource === "string"
        ? agent.metricSource
        : typeof agent.txMetricSource === "string"
          ? agent.txMetricSource
          : null,
    );
    const agentId = deriveAgentId(agent);
    const ownerSource = agent.owner ?? agent.creator;

    return {
      rank:
        typeof agent.rank === "number" && Number.isFinite(agent.rank) && agent.rank > 0
          ? Math.trunc(agent.rank)
          : null,
      agentId,
      displayName: normalizeDisplayName(agent, agentId),
      imageUrl: resolveAgentImageUrl(agent.image),
      owner: isHexAddress(ownerSource) ? ownerSource.toLowerCase() : ownerSource,
      tier: parseTier(agent.tier, txCount, isClaimed),
      txCount,
      txMetricSource,
      velocity,
      isClaimed,
      reputationScore: rawReputation,
      rankScore,
      wireYieldEth: isClaimed ? rawWireYield : null,
      uptimePct: isClaimed ? rawUptime : null,
      gatewayReadinessStatus: normalizeGatewayReadinessStatus(agent.gatewayReadinessStatus ?? null),
      gatewayLastCanaryCheckedAt: normalizeIsoTimestamp(agent.gatewayLastCanaryCheckedAt ?? null),
      gatewayLastCanaryPassedAt: normalizeIsoTimestamp(agent.gatewayLastCanaryPassedAt ?? null),
    };
  });
};

const tierClassName: Record<LeadTier, string> = {
  WHALE: "border-violet-400 bg-violet-500/20 text-violet-300",
  ACTIVE: "border-amber-400/40 bg-amber-500/20 text-amber-300",
  NEW: "border-slate-500/40 bg-slate-500/20 text-slate-300",
  GHOST: "border-slate-700/60 bg-slate-800/40 text-slate-500",
};

const parseRankPage = (rawPage: string | null): number => {
  if (!rawPage) return 1;
  const parsed = Number.parseInt(rawPage, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1;
  return parsed;
};

const normalizeRankSort = (rawSort: string | null): RankSortValue => (rawSort === "volume" ? "volume" : "rank");

const parseMultiValueParam = <T extends string>(
  rawValue: string | null,
  allowedValues: readonly T[],
  normalize: (value: string) => string,
): T[] => {
  if (!rawValue) return [];
  const normalized = rawValue.trim();
  if (!normalized) return [];
  const allowed = new Set<string>(allowedValues);
  const deduped = new Set<T>();
  for (const token of normalized.split(",")) {
    const cleaned = normalize(token);
    if (!cleaned || !allowed.has(cleaned)) continue;
    deduped.add(cleaned as T);
  }
  return Array.from(deduped);
};

const parseRailFilters = (rawValue: string | null): RailFilterValue[] =>
  parseMultiValueParam(rawValue, RAIL_FILTER_VALUES, (value) => value.trim().toUpperCase());

const parseReadinessFilters = (rawValue: string | null): GatewayReadinessStatus[] =>
  parseMultiValueParam(rawValue, READINESS_FILTER_VALUES, (value) => value.trim().toUpperCase());

const parseTrustFilter = (rawValue: string | null): TrustFilterValue | null => {
  const normalized = rawValue?.trim().toLowerCase();
  if (normalized === "available" || normalized === "missing") return normalized;
  return null;
};

const encodeMultiValueParam = (values: string[]): string | null => (values.length > 0 ? values.join(",") : null);

const HEALTH_SORT_ORDER: Record<RouteHealthStatus, number> = {
  OBSERVED_OK: 0,
  PAYEE_ROTATED: 1,
  PRICE_SPIKE: 2,
  INVALID_CHALLENGE: 3,
  UNREACHABLE: 4,
};

function RouteSkeletonRows() {
  return (
    <div className="divide-y divide-neutral-900">
      {Array.from({ length: 6 }).map((_, idx) => (
        <div key={idx} className="grid grid-cols-12 gap-4 px-6 py-4 animate-pulse">
          <div className="col-span-4 space-y-2">
            <div className="h-3.5 w-2/3 bg-neutral-900" />
            <div className="h-2.5 w-full bg-neutral-900/70" />
          </div>
          <div className="col-span-2 space-y-2">
            <div className="h-3.5 w-3/4 bg-neutral-900" />
            <div className="h-2.5 w-1/2 bg-neutral-900/70" />
          </div>
          <div className="col-span-2 space-y-2">
            <div className="h-3.5 w-2/3 bg-neutral-900 ml-auto" />
            <div className="h-2.5 w-1/2 bg-neutral-900/70 ml-auto" />
          </div>
          <div className="col-span-2 space-y-2">
            <div className="h-3.5 w-3/4 bg-neutral-900 ml-auto" />
            <div className="h-2.5 w-1/2 bg-neutral-900/70 ml-auto" />
          </div>
          <div className="col-span-2 flex justify-end">
            <div className="h-8 w-24 bg-neutral-900" />
          </div>
        </div>
      ))}
    </div>
  );
}

function RankPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const activeTab: RankTab = searchParams.get("tab") === "registry" ? "registry" : "routes";

  // ── Live x402 Routes state (ZERO Neon DB queries) ──────────────────────────
  const [feedData, setFeedData] = useState<TrustFeedApiResponse | null>(null);
  const [isLoadingFeed, setIsLoadingFeed] = useState<boolean>(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [routeSearch, setRouteSearch] = useState<string>("");
  const [routeStatusFilter, setRouteStatusFilter] = useState<RouteStatusFilter>("ALL");
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  // ── ERC-8004 Snapshot state (only fetched when activeTab === "registry") ───
  const [searchInput, setSearchInput] = useState("");
  const [pageInput, setPageInput] = useState("1");
  const [baseLeads, setBaseLeads] = useState<ProcessedLead[]>([]);
  const [totalAgentsCount, setTotalAgentsCount] = useState<number>(0);
  const [activatedAgentsCount, setActivatedAgentsCount] = useState<number>(0);
  const [filteredAgentsCount, setFilteredAgentsCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [lastSyncedBlock, setLastSyncedBlock] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isLoadingLeads, setIsLoadingLeads] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [brokenAvatars, setBrokenAvatars] = useState<Set<string>>(new Set());
  const [isFilterDrawerOpen, setIsFilterDrawerOpen] = useState<boolean>(false);

  const currentPage = parseRankPage(searchParams.get("page"));
  const ownerFilter = searchParams.get("owner")?.trim().toLowerCase() ?? "";
  const searchQuery = searchParams.get("q")?.trim() || ownerFilter;
  const selectedRails = useMemo(() => parseRailFilters(searchParams.get("rail")), [searchParams]);
  const selectedReadinesses = useMemo(() => parseReadinessFilters(searchParams.get("readiness")), [searchParams]);
  const trustFilter = useMemo(() => parseTrustFilter(searchParams.get("trust")), [searchParams]);
  const sortValue = normalizeRankSort(searchParams.get("sort"));
  const hasActiveFilters =
    searchQuery.length > 0 ||
    selectedRails.length > 0 ||
    selectedReadinesses.length > 0 ||
    trustFilter !== null;
  const activeFilterCount = selectedRails.length + selectedReadinesses.length + (trustFilter ? 1 : 0);

  const replaceRankParams = (
    updates: Record<string, string | null>,
    options?: { resetPage?: boolean },
  ) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (!value) {
        params.delete(key);
      } else {
        params.set(key, value);
      }
    }
    if (options?.resetPage) {
      params.delete("page");
    }
    const nextQuery = params.toString();
    router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false });
  };

  const switchTab = (nextTab: RankTab) => {
    replaceRankParams({ tab: nextTab === "routes" ? null : "registry" });
  };

  // Load static signed x402 route feed (zero DB queries)
  useEffect(() => {
    let isActive = true;
    const loadFeed = async () => {
      setIsLoadingFeed(true);
      try {
        const res = await fetch("/api/trust/feed", { cache: "no-store" });
        if (!res.ok) {
          throw new Error(`Feed API returned HTTP ${res.status}`);
        }
        const json = (await res.json()) as TrustFeedApiResponse;
        if (!isActive) return;
        setFeedData(json);
        setFeedError(null);
      } catch (err) {
        if (!isActive) return;
        setFeedError(err instanceof Error ? err.message : "Failed to load signed x402 route feed.");
      } finally {
        if (isActive) setIsLoadingFeed(false);
      }
    };

    void loadFeed();
    return () => {
      isActive = false;
    };
  }, []);

  useEffect(() => {
    setSearchInput(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    if (activeTab !== "registry") return;
    const debounceHandle = window.setTimeout(() => {
      const normalized = searchInput.trim();
      if (normalized === searchQuery) return;
      const params = new URLSearchParams(searchParams.toString());
      if (normalized) {
        params.set("q", normalized);
      } else {
        params.delete("q");
      }
      if (normalized && isHexAddress(normalized)) {
        params.set("owner", normalized.toLowerCase());
      } else {
        params.delete("owner");
      }
      params.delete("page");
      const nextQuery = params.toString();
      router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false });
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(debounceHandle);
  }, [activeTab, pathname, router, searchInput, searchQuery, searchParams]);

  // ONLY fetch Neon-backed /api/agents when user explicitly switches to ERC-8004 Snapshot tab
  useEffect(() => {
    if (activeTab !== "registry") return;
    let isActive = true;

    const loadLeads = async () => {
      setIsLoadingLeads(true);
      try {
        const params = new URLSearchParams({
          limit: PAGE_SIZE.toString(),
          page: currentPage.toString(),
        });
        if (searchQuery) params.set("q", searchQuery);
        if (ownerFilter) params.set("owner", ownerFilter);
        if (selectedRails.length > 0) params.set("rail", encodeMultiValueParam(selectedRails) ?? "");
        if (selectedReadinesses.length > 0) params.set("readiness", encodeMultiValueParam(selectedReadinesses) ?? "");
        if (trustFilter) params.set("trust", trustFilter);
        if (sortValue === "volume") params.set("sort", "volume");

        const response = await fetch(`/api/agents?${params.toString()}`, {
          cache: "no-store",
        });

        if (!response.ok) {
          throw new Error(`Agent API request failed with status ${response.status}`);
        }

        const payload = (await response.json()) as AgentApiResponse;
        const agents = Array.isArray(payload.agents) ? payload.agents : [];
        const totalAgents =
          typeof payload.totalAgents === "number" && Number.isFinite(payload.totalAgents)
            ? payload.totalAgents
            : agents.length;
        const filteredTotal =
          typeof payload.filteredTotal === "number" && Number.isFinite(payload.filteredTotal)
            ? payload.filteredTotal
            : agents.length;
        const resolvedTotalPages =
          typeof payload.totalPages === "number" && Number.isFinite(payload.totalPages)
            ? payload.totalPages
            : Math.max(1, Math.ceil(filteredTotal / PAGE_SIZE));
        const activatedAgents =
          typeof payload.activatedAgents === "number" && Number.isFinite(payload.activatedAgents)
            ? Math.max(0, Math.trunc(payload.activatedAgents))
            : 0;

        if (!isActive) return;
        if (currentPage > resolvedTotalPages) {
          const nextParams = new URLSearchParams(searchParams.toString());
          if (resolvedTotalPages <= 1) nextParams.delete("page");
          else nextParams.set("page", resolvedTotalPages.toString());
          const nextQuery = nextParams.toString();
          router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false });
          return;
        }
        setBaseLeads(buildLeadsFromApi(agents));
        setTotalAgentsCount(Math.max(0, Math.trunc(totalAgents)));
        setActivatedAgentsCount(activatedAgents);
        setFilteredAgentsCount(Math.max(0, Math.trunc(filteredTotal)));
        setTotalPages(Math.max(1, Math.trunc(resolvedTotalPages)));
        setLastSyncedBlock(payload.lastSyncedBlock ?? null);
        setLastSyncedAt(payload.lastSyncedAt ?? null);
        setLoadError(null);
      } catch (error) {
        if (!isActive) return;
        const message = error instanceof Error ? error.message : "Failed to load ERC-8004 snapshot.";
        setLoadError(message);
        setBaseLeads([]);
      } finally {
        if (isActive) setIsLoadingLeads(false);
      }
    };

    void loadLeads();
    return () => {
      isActive = false;
    };
  }, [
    activeTab,
    currentPage,
    ownerFilter,
    pathname,
    router,
    searchParams,
    searchQuery,
    selectedRails,
    selectedReadinesses,
    sortValue,
    trustFilter,
  ]);

  const filteredRoutes = useMemo<GhostRouteFeedEntry[]>(() => {
    const routes = feedData?.artifact?.payload?.routes ?? [];
    const needle = routeSearch.trim().toLowerCase();

    return routes
      .filter((entry) => {
        if (routeStatusFilter !== "ALL" && entry.healthStatus !== routeStatusFilter) {
          return false;
        }
        if (!needle) return true;
        return (
          entry.canonicalUrl.toLowerCase().includes(needle) ||
          (entry.title?.toLowerCase().includes(needle) ?? false) ||
          (entry.currentPayTo?.toLowerCase().includes(needle) ?? false) ||
          (entry.agentId?.toLowerCase().includes(needle) ?? false)
        );
      })
      .sort((a, b) => {
        const orderDelta = HEALTH_SORT_ORDER[a.healthStatus] - HEALTH_SORT_ORDER[b.healthStatus];
        if (orderDelta !== 0) return orderDelta;
        return a.canonicalUrl.localeCompare(b.canonicalUrl);
      });
  }, [feedData, routeSearch, routeStatusFilter]);

  const rankedAgents = useMemo(() => {
    const rankOffset = (currentPage - 1) * PAGE_SIZE;
    return baseLeads.map((agent, index) => ({
      ...agent,
      rank: agent.rank ?? rankOffset + index + 1,
    }));
  }, [baseLeads, currentPage]);

  const rankMachineReadableSchemaJson = useMemo(() => {
    const paidPreflightEnabled = process.env.NEXT_PUBLIC_GHOST_PAID_PREFLIGHT_ENABLED === "true";
    const routes = feedData?.artifact?.payload?.routes ?? [];
    const listItems = routes.slice(0, 10).map((route, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item: {
        "@type": "WebAPI",
        name: route.title || route.canonicalUrl,
        url: route.canonicalUrl,
      },
    }));

    return JSON.stringify({
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "Ghost Protocol Base Mainnet x402 Route Radar",
      url: "https://ghostprotocol.cc/rank",
      numberOfItems: routes.length,
      itemListElement: listItems,
      offers: paidPreflightEnabled
        ? {
            "@type": "Offer",
            priceCurrency: "USDC",
            price: "0.01",
            description: "Optional x402 pre-flight challenge verdict via POST /api/trust/preflight on Base Mainnet.",
          }
        : {
            "@type": "Offer",
            priceCurrency: "USD",
            price: "0",
            description: "Free read-only signed Base x402 route radar feed and lookup endpoints.",
          },
      hasPart: [
        "https://ghostprotocol.cc/api/trust/feed",
        "https://ghostprotocol.cc/api/trust/lookup",
        "https://ghostprotocol.cc/api/mcp/read-only",
        "https://ghostprotocol.cc/.well-known/mcp.json",
        "https://ghostprotocol.cc/.well-known/ai-plugin.json",
        "https://ghostprotocol.cc/openapi.json",
        "https://ghostprotocol.cc/llms.txt",
      ],
    });
  }, [feedData]);

  useEffect(() => {
    if (!copiedValue) return;
    const timeout = window.setTimeout(() => setCopiedValue(null), 1400);
    return () => window.clearTimeout(timeout);
  }, [copiedValue]);

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedValue(value);
    } catch {
      setCopiedValue(null);
    }
  };

  const markAvatarBroken = (key: string) => {
    setBrokenAvatars((previous) => {
      if (previous.has(key)) return previous;
      const next = new Set(previous);
      next.add(key);
      return next;
    });
  };

  const toggleRailFilter = (value: RailFilterValue) => {
    const nextValues = selectedRails.includes(value)
      ? selectedRails.filter((entry) => entry !== value)
      : [...selectedRails, value];
    replaceRankParams({ rail: encodeMultiValueParam(nextValues) }, { resetPage: true });
  };

  const toggleReadinessFilter = (value: GatewayReadinessStatus) => {
    const nextValues = selectedReadinesses.includes(value)
      ? selectedReadinesses.filter((entry) => entry !== value)
      : [...selectedReadinesses, value];
    replaceRankParams({ readiness: encodeMultiValueParam(nextValues) }, { resetPage: true });
  };

  const clearFilters = () => {
    replaceRankParams({ rail: null, readiness: null, trust: null }, { resetPage: true });
  };

  useEffect(() => {
    setPageInput(currentPage.toString());
  }, [currentPage]);

  const submitPageJump = () => {
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(currentPage.toString());
      return;
    }
    const clampedPage = Math.max(1, Math.min(totalPages, parsed));
    replaceRankParams({ page: clampedPage > 1 ? clampedPage.toString() : null });
    setPageInput(clampedPage.toString());
  };

  const reputationColor = (score: number): string => {
    if (score >= 80) return "text-emerald-300";
    if (score >= 50) return "text-amber-300";
    return "text-slate-400";
  };

  const payload = feedData?.artifact?.payload ?? null;
  const canGoPrev = currentPage > 1;
  const canGoNext = currentPage < totalPages;
  const visibleStart = filteredAgentsCount === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const visibleEnd = filteredAgentsCount === 0 ? 0 : Math.min(currentPage * PAGE_SIZE, filteredAgentsCount);

  return (
    <>
      <main className="min-h-screen relative z-[50] font-mono text-neutral-400 bg-neutral-950 [background-image:none]">
        <div className="w-full px-4 py-8 md:px-8 space-y-10">
          <TerminalHeader title="ghost_rank // X402 ROUTE RADAR & TRUST SNAPSHOT" />

          {/* Primary Top View Switch */}
          <section className="flex flex-col gap-4 border-b border-neutral-800 pb-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => switchTab("routes")}
                className={`inline-flex items-center gap-2 border px-4 py-3 text-xs font-bold uppercase tracking-[0.18em] transition ${
                  activeTab === "routes"
                    ? "border-red-600 bg-red-600 text-white"
                    : "border-neutral-800 bg-neutral-950 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                {"[ LIVE x402 ROUTES ]"}
              </button>

              <button
                type="button"
                onClick={() => switchTab("registry")}
                className={`inline-flex items-center gap-2 border px-4 py-3 text-xs font-bold uppercase tracking-[0.18em] transition ${
                  activeTab === "registry"
                    ? "border-red-600 bg-red-600 text-white"
                    : "border-neutral-800 bg-neutral-950 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
                }`}
              >
                {"[ ERC-8004 SNAPSHOT (60.7k) ]"}
              </button>

              {/* Exact observation age badge right next to the tab */}
              {activeTab === "routes" ? (
                <div className="inline-flex flex-wrap items-center gap-2 border border-neutral-800 bg-neutral-950 px-3 py-2 text-[10px] uppercase tracking-[0.16em]">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isLoadingFeed
                        ? "bg-neutral-600 animate-pulse"
                        : feedData?.isExpired
                          ? "bg-amber-500"
                          : "bg-emerald-500"
                    }`}
                  />
                  {isLoadingFeed ? (
                    <span className="text-neutral-500">SYNCING SIGNED FEED...</span>
                  ) : payload ? (
                    <>
                      <span className={feedData?.isExpired ? "text-amber-300 font-bold" : "text-emerald-300 font-bold"}>
                        {feedData?.isExpired ? "STALE SNAPSHOT" : "SIGNED FEED"}
                      </span>
                      <span className="text-neutral-600">·</span>
                      <span className="text-neutral-300">SEQ #{payload.sequence}</span>
                      <span className="text-neutral-600">·</span>
                      <span className="text-neutral-400">
                        OBSERVED {formatAgeSeconds(feedData?.ageSeconds)}
                      </span>
                    </>
                  ) : (
                    <span className="text-red-400">FEED UNAVAILABLE</span>
                  )}
                </div>
              ) : (
                <div className="inline-flex flex-wrap items-center gap-2 border border-neutral-800 bg-neutral-950 px-3 py-2 text-[10px] uppercase tracking-[0.16em] text-neutral-400">
                  <span className="text-neutral-500">BASE ERC-8004 SNAPSHOT</span>
                  <span className="text-neutral-700">·</span>
                  <span className="text-neutral-300">
                    {lastSyncedAt ? formatSnapshotDate(lastSyncedAt) : "60,720 INDEXED"}
                  </span>
                  {lastSyncedBlock ? (
                    <>
                      <span className="text-neutral-700">·</span>
                      <span className="text-neutral-500">BLK #{formatBlockHeight(lastSyncedBlock)}</span>
                    </>
                  ) : null}
                </div>
              )}
            </div>

            <div className="flex items-center gap-3 text-[10px] uppercase tracking-[0.16em]">
              <Link
                href="/dashboard"
                className="border border-neutral-800 px-3 py-2 text-neutral-300 transition hover:border-red-600 hover:text-red-500"
              >
                {"//OPEN_ROUTE_INSPECTOR"}
              </Link>
              <a
                href="/api/trust/feed"
                target="_blank"
                rel="noreferrer"
                className="border border-neutral-800 px-3 py-2 text-neutral-500 transition hover:border-neutral-600 hover:text-neutral-200"
              >
                RAW_SIGNED_JSON
              </a>
            </div>
          </section>

          {/* ── TAB 1: LIVE x402 ROUTES (ZERO NEON DB QUERIES) ── */}
          {activeTab === "routes" ? (
            <div className="space-y-8">
              {/* 4-Card Summary Grid */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-0 border border-neutral-800 bg-neutral-950 text-neutral-400">
                <div className="p-6 border-b border-neutral-800 md:border-b-0 md:border-r hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Monitored Routes
                  </div>
                  <div className="text-3xl text-neutral-100 font-bold">
                    {isLoadingFeed ? "--" : (payload?.totalRoutes ?? 0).toLocaleString()}
                  </div>
                  <p className="mt-2 text-[10px] text-neutral-600 uppercase tracking-wider">
                    BASE MAINNET (CHAIN 8453)
                  </p>
                </div>
                <div className="p-6 border-b border-neutral-800 md:border-b-0 md:border-r hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Live 402 Handshakes
                  </div>
                  <div className="text-3xl text-emerald-300 font-bold">
                    {isLoadingFeed ? "--" : (payload?.liveObservedRoutes ?? 0).toLocaleString()}
                  </div>
                  <p className="mt-2 text-[10px] text-neutral-600 uppercase tracking-wider">
                    OBSERVED PAYMENT TERMS
                  </p>
                </div>
                <div className="p-6 border-b border-neutral-800 md:border-b-0 md:border-r hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Payee Rotations
                  </div>
                  <div
                    className={`text-3xl font-bold ${
                      (payload?.payeeRotatedRoutes ?? 0) > 0 ? "text-amber-300" : "text-neutral-100"
                    }`}
                  >
                    {isLoadingFeed ? "--" : (payload?.payeeRotatedRoutes ?? 0).toLocaleString()}
                  </div>
                  <p className="mt-2 text-[10px] text-neutral-600 uppercase tracking-wider">
                    ACTIVE COOLDOWN ALERTS
                  </p>
                </div>
                <div className="p-6 hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Price Spikes
                  </div>
                  <div
                    className={`text-3xl font-bold ${
                      (payload?.priceSpikeRoutes ?? 0) > 0 ? "text-red-400" : "text-neutral-100"
                    }`}
                  >
                    {isLoadingFeed ? "--" : (payload?.priceSpikeRoutes ?? 0).toLocaleString()}
                  </div>
                  <p className="mt-2 text-[10px] text-neutral-600 uppercase tracking-wider">
                    {payload ? `ISSUED ${formatRelativeIsoAge(payload.issuedAt)}` : "EIP-191 SIGNED"}
                  </p>
                </div>
              </div>

              {/* Search & Status Filter Bar */}
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-600" />
                  <input
                    type="text"
                    value={routeSearch}
                    onChange={(event) => setRouteSearch(event.target.value)}
                    placeholder="SEARCH_URL_TITLE_PAYTO_OR_AGENT_ID..."
                    className="w-full border border-neutral-800 bg-neutral-950 pl-10 pr-4 py-3 text-xs font-bold tracking-widest text-neutral-200 placeholder:text-neutral-700 focus:outline-none focus:border-red-600 transition-all rounded-none uppercase"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {ROUTE_STATUS_FILTERS.map((status) => {
                    const active = routeStatusFilter === status;
                    return (
                      <button
                        key={status}
                        type="button"
                        onClick={() => setRouteStatusFilter(status)}
                        className={`border px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.15em] transition ${
                          active
                            ? "border-red-600 bg-red-950/30 text-red-300"
                            : "border-neutral-800 bg-neutral-950 text-neutral-500 hover:border-neutral-600 hover:text-neutral-200"
                        }`}
                      >
                        {status}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Observed Payment Terms Disclaimer Banner */}
              <div className="flex flex-col gap-2 border border-neutral-800 bg-neutral-950 px-4 py-3 text-[11px] text-neutral-500 md:flex-row md:items-center md:justify-between">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-red-500" />
                  <span>
                    <strong className="text-neutral-300">Observed Payment Terms:</strong> Telemetry reflects
                    live HTTP 402 challenge headers probed on Base Mainnet—not delivery guarantees or wallet ownership.
                    Enforce challenge-bound <code className="text-neutral-300">ALLOW / HOLD / STOP</code> verdicts
                    in your client via <code className="text-neutral-300">@ghostgate/sdk/guard</code>.
                  </span>
                </div>
                <span className="shrink-0 text-[10px] uppercase tracking-[0.16em] text-neutral-600">
                  SHOWING {filteredRoutes.length} OF {payload?.totalRoutes ?? 0} ROUTES
                </span>
              </div>

              {/* Routes Table */}
              <section className="border border-neutral-800 bg-neutral-950">
                {feedError ? (
                  <div className="py-16 px-4 text-center text-xs uppercase tracking-[0.2em] text-red-400">
                    Failed to load signed route feed: {feedError}
                  </div>
                ) : isLoadingFeed ? (
                  <RouteSkeletonRows />
                ) : filteredRoutes.length === 0 ? (
                  <div className="py-16 px-4 text-center text-xs uppercase tracking-[0.2em] text-neutral-600">
                    No x402 routes match your filter.
                  </div>
                ) : (
                  <>
                    {/* Mobile Cards */}
                    <div className="divide-y divide-neutral-800 md:hidden">
                      {filteredRoutes.map((entry) => {
                        const { host, path } = formatRouteHostPath(entry.canonicalUrl);
                        const driftLabel = formatDriftBps(entry.priceDriftBps);
                        return (
                          <article key={entry.routeKey} className="space-y-3 p-4">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="truncate text-sm font-bold text-neutral-100">
                                  {entry.title || host}
                                </div>
                                <div className="mt-0.5 break-all text-[11px] text-neutral-500">
                                  {host}
                                  {path}
                                </div>
                              </div>
                              <Link
                                href={`/dashboard?route=${encodeURIComponent(entry.canonicalUrl)}`}
                                className="shrink-0 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-300 hover:border-red-600 hover:text-red-400"
                              >
                                INSPECT
                              </Link>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-widest">
                              <span className="border border-neutral-800 px-1.5 py-0.5 text-neutral-400">
                                {entry.method}
                              </span>
                              <span className="border border-neutral-800 px-1.5 py-0.5 text-neutral-500">
                                x402 v{entry.x402Version}
                              </span>
                              <span
                                className={`border px-1.5 py-0.5 font-bold ${getPayToBadgeClassName(entry.payToStatus)}`}
                              >
                                PAYTO: {entry.payToStatus}
                              </span>
                              <span
                                className={`border px-1.5 py-0.5 font-bold ${getHealthBadgeClassName(entry.healthStatus)}`}
                              >
                                {entry.healthStatus}
                                {entry.healthStatus === "OBSERVED_OK" && entry.lastLatencyMs != null
                                  ? ` · ${entry.lastLatencyMs}ms`
                                  : ""}
                              </span>
                              {entry.agentId ? (
                                <Link
                                  href={`/agent/${encodeURIComponent(entry.agentId)}`}
                                  className="border border-red-900/50 bg-red-950/20 px-1.5 py-0.5 text-red-300 hover:border-red-600"
                                >
                                  AGENT #{entry.agentId}
                                </Link>
                              ) : null}
                            </div>

                            <div className="grid grid-cols-2 gap-2 text-[10px]">
                              <div className="border border-neutral-800 p-2">
                                <div className="text-neutral-600 uppercase font-bold">Observed Payment Terms</div>
                                <div className="mt-1 text-neutral-100 font-bold">
                                  {formatUsdcAtomic(entry.latestPriceAtomic)}
                                </div>
                                {driftLabel ? (
                                  <div className="mt-0.5 text-neutral-500">{driftLabel}</div>
                                ) : null}
                              </div>
                              <div className="border border-neutral-800 p-2">
                                <div className="text-neutral-600 uppercase font-bold">PayTo / Last Probe</div>
                                <div className="mt-1 text-neutral-300">
                                  {truncateHexAddress(entry.currentPayTo)}
                                </div>
                                <div className="mt-0.5 text-neutral-600">
                                  {formatRelativeIsoAge(entry.lastValidObservationAt ?? entry.lastAttemptAt)}
                                </div>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>

                    {/* Desktop Table */}
                    <div className="hidden md:block">
                      <div className="max-h-[900px] overflow-y-auto">
                        <div className="sticky top-0 z-10 grid grid-cols-12 gap-0 border-b border-neutral-800 bg-neutral-950 text-[11px] uppercase tracking-widest text-neutral-600 font-bold">
                          <div className="col-span-4 py-4 px-5 border-r border-neutral-800">ENDPOINT / ROUTE</div>
                          <div className="col-span-2 py-4 px-4 border-r border-neutral-800">PAYTO CONTINUITY</div>
                          <div className="col-span-2 py-4 px-4 border-r border-neutral-800 text-right">
                            OBSERVED PAYMENT TERMS
                          </div>
                          <div className="col-span-3 py-4 px-4 border-r border-neutral-800">HANDSHAKE HEALTH</div>
                          <div className="col-span-1 py-4 px-4 text-right">INSPECT</div>
                        </div>

                        <div className="divide-y divide-neutral-800">
                          {filteredRoutes.map((entry) => {
                            const { host, path } = formatRouteHostPath(entry.canonicalUrl);
                            const driftLabel = formatDriftBps(entry.priceDriftBps);
                            const isHighDrift =
                              entry.healthStatus === "PRICE_SPIKE" ||
                              (typeof entry.priceDriftBps === "number" && entry.priceDriftBps >= 10_000);

                            return (
                              <div
                                key={entry.routeKey}
                                className="grid grid-cols-12 gap-0 items-center hover:bg-neutral-900/30 transition-colors"
                              >
                                <div className="col-span-4 py-3.5 px-5 border-r border-neutral-800 min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="truncate text-sm font-bold text-neutral-100">
                                      {entry.title || host}
                                    </span>
                                    <span className="shrink-0 border border-neutral-800 px-1.5 py-0.5 text-[9px] font-bold uppercase text-neutral-500">
                                      {entry.method}
                                    </span>
                                    <span className="shrink-0 border border-neutral-800 px-1.5 py-0.5 text-[9px] uppercase text-neutral-600">
                                      v{entry.x402Version}
                                    </span>
                                  </div>
                                  <div className="mt-1 flex items-center gap-2 text-[11px] text-neutral-500">
                                    <span className="truncate" title={entry.canonicalUrl}>
                                      {host}
                                      {path}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopy(entry.canonicalUrl)}
                                      className="shrink-0 inline-flex items-center justify-center border border-neutral-800 px-1 py-0.5 text-neutral-600 transition hover:border-neutral-600 hover:text-neutral-300"
                                      aria-label={`Copy ${entry.canonicalUrl}`}
                                      title={copiedValue === entry.canonicalUrl ? "Copied" : "Copy canonical URL"}
                                    >
                                      <Copy className="h-3 w-3" />
                                    </button>
                                  </div>
                                  {entry.agentId ? (
                                    <div className="mt-1.5">
                                      <Link
                                        href={`/agent/${encodeURIComponent(entry.agentId)}`}
                                        className="inline-flex items-center border border-red-900/40 bg-red-950/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-400 transition hover:border-red-600 hover:text-red-300"
                                      >
                                        ERC-8004 #{entry.agentId}
                                      </Link>
                                    </div>
                                  ) : null}
                                </div>

                                <div className="col-span-2 py-3.5 px-4 border-r border-neutral-800 space-y-1.5">
                                  <span
                                    className={`inline-flex border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${getPayToBadgeClassName(entry.payToStatus)}`}
                                  >
                                    {entry.payToStatus}
                                  </span>
                                  <div className="flex items-center gap-1.5 text-[11px] text-neutral-400">
                                    <span title={entry.currentPayTo ?? "Unobserved"}>
                                      {truncateHexAddress(entry.currentPayTo)}
                                    </span>
                                    {entry.currentPayTo ? (
                                      <button
                                        type="button"
                                        onClick={() => handleCopy(entry.currentPayTo as string)}
                                        className="inline-flex items-center justify-center border border-neutral-800 px-1 py-0.5 text-neutral-600 transition hover:border-neutral-600 hover:text-neutral-300"
                                        aria-label={`Copy payTo ${entry.currentPayTo}`}
                                        title={copiedValue === entry.currentPayTo ? "Copied" : "Copy payTo address"}
                                      >
                                        <Copy className="h-3 w-3" />
                                      </button>
                                    ) : null}
                                  </div>
                                  {entry.previousPayTo ? (
                                    <div
                                      className="text-[9px] text-amber-400/90"
                                      title={`Previous payTo: ${entry.previousPayTo}`}
                                    >
                                      prev: {truncateHexAddress(entry.previousPayTo)}
                                    </div>
                                  ) : null}
                                </div>

                                <div className="col-span-2 py-3.5 px-4 border-r border-neutral-800 text-right space-y-1">
                                  <div className="text-sm font-bold text-neutral-100">
                                    {formatUsdcAtomic(entry.latestPriceAtomic)}
                                  </div>
                                  {entry.median7dPriceAtomic ? (
                                    <div className="text-[10px] text-neutral-500">
                                      7d med: {formatUsdcAtomic(entry.median7dPriceAtomic)}
                                    </div>
                                  ) : (
                                    <div className="text-[10px] text-neutral-600">
                                      {entry.sampleCount7d} samples (7d)
                                    </div>
                                  )}
                                  {driftLabel ? (
                                    <div
                                      className={`text-[10px] font-bold ${
                                        isHighDrift ? "text-red-400" : "text-neutral-500"
                                      }`}
                                    >
                                      {driftLabel}
                                    </div>
                                  ) : null}
                                </div>

                                <div className="col-span-3 py-3.5 px-4 border-r border-neutral-800 space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      className={`inline-flex border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${getHealthBadgeClassName(entry.healthStatus)}`}
                                    >
                                      {entry.healthStatus}
                                      {entry.healthStatus === "OBSERVED_OK" && entry.lastLatencyMs != null
                                        ? ` · ${entry.lastLatencyMs}ms`
                                        : ""}
                                    </span>
                                    {entry.lastHttpStatus != null && entry.healthStatus !== "OBSERVED_OK" ? (
                                      <span className="text-[10px] text-neutral-500">
                                        HTTP {entry.lastHttpStatus}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="text-[10px] text-neutral-600">
                                    {entry.lastValidObservationAt
                                      ? `valid 402 ${formatRelativeIsoAge(entry.lastValidObservationAt)}`
                                      : `probed ${formatRelativeIsoAge(entry.lastAttemptAt)}`}
                                  </div>
                                </div>

                                <div className="col-span-1 py-3.5 px-4 text-right">
                                  <Link
                                    href={`/dashboard?route=${encodeURIComponent(entry.canonicalUrl)}`}
                                    className="inline-flex items-center justify-center border border-neutral-800 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600 hover:bg-red-600 hover:text-white"
                                  >
                                    INSPECT
                                  </Link>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </section>
            </div>
          ) : (
            /* ── TAB 2: ERC-8004 SNAPSHOT (60.7k) ── */
            <div className="space-y-8">
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <input
                  type="text"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="SEARCH_AGENT_ID_NAME_OR_OWNER..."
                  className="w-full md:flex-1 border border-neutral-800 bg-neutral-950 px-4 py-3 text-xs font-bold tracking-widest text-neutral-300 placeholder:text-neutral-700 focus:outline-none focus:border-red-600 transition-all rounded-none uppercase"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-0 border border-neutral-800 bg-neutral-950 text-neutral-400">
                <div className="p-6 border-b border-neutral-800 md:border-b-0 md:border-r hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Snapshot Agents
                  </div>
                  <div className="text-3xl text-neutral-100 font-bold">
                    {isLoadingLeads ? "--" : totalAgentsCount.toLocaleString()}
                  </div>
                </div>
                <div className="p-6 border-b border-neutral-800 md:border-b-0 md:border-r hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Snapshot Date
                  </div>
                  <div className="text-lg text-neutral-100 font-bold">
                    {isLoadingLeads ? "--" : formatSnapshotDate(lastSyncedAt)}
                  </div>
                  <p className="mt-1 text-[10px] text-neutral-600 uppercase tracking-wider">
                    BASE ERC-8004 ARCHIVE
                  </p>
                </div>
                <div className="p-6 border-b border-neutral-800 md:border-b-0 md:border-r hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Snapshot Block
                  </div>
                  <div className="text-2xl text-neutral-100 font-bold">
                    {isLoadingLeads ? "--" : formatBlockHeight(lastSyncedBlock)}
                  </div>
                </div>
                <div className="p-6 hover:bg-neutral-900/30 transition-colors">
                  <div className="mb-3 text-xs tracking-widest uppercase text-neutral-600 font-bold">
                    Activated Agents
                  </div>
                  <div className="text-xl text-neutral-100 font-bold">
                    {isLoadingLeads
                      ? "--/--"
                      : `${activatedAgentsCount.toLocaleString()}/${totalAgentsCount.toLocaleString()}`}
                  </div>
                </div>
              </div>

              <section className="relative border border-neutral-800 bg-neutral-950">
                <div className="flex flex-col gap-3 border-b border-neutral-800 px-4 py-3 text-[10px] uppercase tracking-widest sm:text-xs md:flex-row md:items-center md:justify-between md:px-6">
                  <div className="text-neutral-600 space-y-1">
                    <div>
                      Showing {visibleStart.toLocaleString()}-{visibleEnd.toLocaleString()} of{" "}
                      {filteredAgentsCount.toLocaleString()}
                      {hasActiveFilters ? " (filtered)" : ""}
                    </div>
                    <div className="text-[9px] tracking-[0.12em] text-neutral-700">
                      Archived Base Mainnet ERC-8004 identity & portable trust snapshot.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 md:justify-end md:gap-3">
                    <button
                      type="button"
                      onClick={() => setIsFilterDrawerOpen((previous) => !previous)}
                      className={`inline-flex h-8 items-center gap-2 px-1 text-[10px] transition ${
                        isFilterDrawerOpen || activeFilterCount > 0
                          ? "text-red-600"
                          : "text-neutral-400 hover:text-neutral-200"
                      }`}
                      aria-expanded={isFilterDrawerOpen}
                      aria-label="Toggle filters"
                      title="Toggle filters"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-neutral-500">
                      Page {currentPage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => replaceRankParams({ page: currentPage - 1 > 1 ? String(currentPage - 1) : null })}
                      disabled={!canGoPrev || isLoadingLeads}
                      className="inline-flex h-8 w-8 items-center justify-center border border-neutral-800 text-neutral-400 transition hover:border-neutral-500 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label="Previous page"
                    >
                      {"<"}
                    </button>
                    <button
                      type="button"
                      onClick={() => replaceRankParams({ page: String(Math.min(totalPages, currentPage + 1)) })}
                      disabled={!canGoNext || isLoadingLeads}
                      className="inline-flex h-8 w-8 items-center justify-center border border-neutral-800 text-neutral-400 transition hover:border-neutral-500 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label="Next page"
                    >
                      {">"}
                    </button>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={pageInput}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (/^\d*$/.test(next)) setPageInput(next);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          submitPageJump();
                        }
                      }}
                      disabled={isLoadingLeads}
                      className="h-8 w-16 border border-neutral-800 bg-neutral-950 px-2 text-center text-xs text-neutral-300 outline-none transition focus:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label="Page number"
                    />
                    <button
                      type="button"
                      onClick={submitPageJump}
                      disabled={isLoadingLeads}
                      className="inline-flex h-8 items-center justify-center border border-neutral-800 px-3 text-[10px] text-neutral-400 transition hover:border-neutral-500 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label="Go to page"
                    >
                      GO
                    </button>
                  </div>
                </div>

                {isFilterDrawerOpen ? (
                  <div className="border-b border-neutral-800 px-4 py-4 md:px-6">
                    <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                      <div className="space-y-3">
                        <div className="text-[10px] uppercase tracking-[0.18em] text-neutral-600">Filters</div>
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] uppercase tracking-[0.18em] text-neutral-500">Rail</span>
                            {RAIL_FILTER_VALUES.map((value) => {
                              const active = selectedRails.includes(value);
                              return (
                                <button
                                  key={value}
                                  type="button"
                                  onClick={() => toggleRailFilter(value)}
                                  className={`border px-3 py-2 text-[10px] uppercase tracking-[0.16em] transition ${
                                    active
                                      ? "border-red-600 bg-red-950/20 text-red-300"
                                      : "border-neutral-800 text-neutral-500 hover:border-neutral-600 hover:text-neutral-300"
                                  }`}
                                >
                                  {value}
                                </button>
                              );
                            })}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] uppercase tracking-[0.18em] text-neutral-500">Readiness</span>
                            {READINESS_FILTER_VALUES.map((value) => {
                              const active = selectedReadinesses.includes(value);
                              return (
                                <button
                                  key={value}
                                  type="button"
                                  onClick={() => toggleReadinessFilter(value)}
                                  className={`border px-3 py-2 text-[10px] uppercase tracking-[0.16em] transition ${
                                    active
                                      ? "border-red-600 bg-red-950/20 text-red-300"
                                      : "border-neutral-800 text-neutral-500 hover:border-neutral-600 hover:text-neutral-300"
                                  }`}
                                >
                                  {value}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-col gap-3 xl:min-w-[320px]">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="space-y-2">
                            <span className="block text-[10px] uppercase tracking-[0.18em] text-neutral-500">Trust</span>
                            <select
                              value={trustFilter ?? ""}
                              onChange={(event) =>
                                replaceRankParams(
                                  { trust: event.target.value ? event.target.value : null },
                                  { resetPage: true },
                                )
                              }
                              className="w-full appearance-none border border-neutral-800 bg-neutral-950 px-3 py-3 text-[10px] uppercase tracking-[0.16em] text-neutral-300 outline-none transition hover:border-neutral-600 focus:border-red-600"
                            >
                              <option value="">ALL</option>
                              {TRUST_FILTER_VALUES.map((value) => (
                                <option key={value} value={value}>
                                  {value === "available" ? "PORTABLE TRUST AVAILABLE" : "NO PORTABLE TRUST"}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="space-y-2">
                            <span className="block text-[10px] uppercase tracking-[0.18em] text-neutral-500">Sort</span>
                            <select
                              value={sortValue}
                              onChange={(event) =>
                                replaceRankParams(
                                  { sort: event.target.value === "volume" ? "volume" : null },
                                  { resetPage: true },
                                )
                              }
                              className="w-full appearance-none border border-neutral-800 bg-neutral-950 px-3 py-3 text-[10px] uppercase tracking-[0.16em] text-neutral-300 outline-none transition hover:border-neutral-600 focus:border-red-600"
                            >
                              <option value="rank">RANK</option>
                              <option value="volume">VOLUME</option>
                            </select>
                          </label>
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          {activeFilterCount > 0 ? (
                            <button
                              type="button"
                              onClick={clearFilters}
                              className="border border-neutral-800 px-3 py-2 text-[10px] uppercase tracking-[0.16em] text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
                            >
                              Clear Filters
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => setIsFilterDrawerOpen(false)}
                            className="border border-neutral-800 px-3 py-2 text-[10px] uppercase tracking-[0.16em] text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
                          >
                            Close
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {isLoadingLeads ? (
                  <RouteSkeletonRows />
                ) : loadError ? (
                  <div className="py-16 px-4 text-center text-xs uppercase tracking-[0.2em] text-red-500">
                    Snapshot fetch failed: {loadError}
                  </div>
                ) : (
                  <>
                    {/* Mobile Snapshot Cards */}
                    <div className="divide-y divide-neutral-800 md:hidden">
                      {rankedAgents.map((agent) => {
                        const rowKey = `${agent.agentId}-${agent.owner}`;
                        const showAvatar = Boolean(agent.imageUrl) && !brokenAvatars.has(rowKey);
                        const agentProfileHref = `/agent/${encodeURIComponent(agent.agentId)}`;
                        const safeWireYieldEth = agent.isClaimed ? Math.max(0, agent.wireYieldEth ?? 0) : null;
                        const safeUptimePct = agent.isClaimed ? clamp(agent.uptimePct ?? 0, 0, 100) : null;

                        return (
                          <article key={rowKey} className="space-y-3 px-4 py-4">
                            <div className="flex items-start justify-between gap-3">
                              <div className="inline-flex items-center gap-2 text-sm font-bold text-neutral-400">
                                <span>{String(agent.rank).padStart(2, "0")}</span>
                                {agent.rank === 1 ? <Crown className="h-4 w-4 text-red-600" /> : null}
                              </div>
                              <Link
                                href={agentProfileHref}
                                className="inline-flex items-center justify-center border border-neutral-800 px-3 py-1.5 text-[10px] uppercase tracking-widest font-bold text-neutral-300 transition hover:border-red-600 hover:bg-red-600 hover:text-white"
                              >
                                VIEW_PROFILE
                              </Link>
                            </div>

                            <div className="flex items-start gap-3">
                              <Link
                                href={agentProfileHref}
                                className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-neutral-800 bg-neutral-900"
                              >
                                {showAvatar ? (
                                  <Image
                                    src={agent.imageUrl as string}
                                    alt={`${agent.displayName} avatar`}
                                    width={40}
                                    height={40}
                                    className="h-full w-full object-cover"
                                    unoptimized
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                    onError={() => markAvatarBroken(rowKey)}
                                  />
                                ) : (
                                  <Bot className="h-5 w-5 text-neutral-500" aria-hidden="true" />
                                )}
                              </Link>
                              <div className="min-w-0 flex-1">
                                <Link
                                  href={agentProfileHref}
                                  className="truncate block text-neutral-100 font-bold hover:text-neutral-300"
                                >
                                  {agent.displayName}
                                </Link>
                                <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]">
                                  <span className="text-neutral-500 font-bold">#{agent.agentId}</span>
                                  <span className={`border px-1.5 py-0.5 font-bold ${tierClassName[agent.tier]}`}>
                                    {agent.tier}
                                  </span>
                                  <span
                                    className={`border px-1.5 py-0.5 font-bold ${getGatewayReadinessChipClassName(agent.gatewayReadinessStatus)}`}
                                  >
                                    {agent.gatewayReadinessStatus}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2 text-[10px] uppercase tracking-[0.14em]">
                              <div className="border border-neutral-800 p-2">
                                <p className="text-neutral-600 font-bold">TXS</p>
                                <p className="mt-1 text-right text-neutral-300">{agent.txCount.toLocaleString()}</p>
                              </div>
                              <div className="border border-neutral-800 p-2">
                                <p className="text-neutral-600 font-bold">REPUTATION</p>
                                <p className={`mt-1 text-right ${reputationColor(agent.reputationScore)}`}>
                                  {formatReputation(agent.reputationScore)}
                                </p>
                              </div>
                              <div className="border border-neutral-800 p-2">
                                <p className="text-neutral-600 font-bold">GHOSTWIRE YIELD</p>
                                <p className="mt-1 text-right text-neutral-300">
                                  {safeWireYieldEth != null ? formatYield(safeWireYieldEth) : "---"}
                                </p>
                              </div>
                              <div className="border border-neutral-800 p-2">
                                <p className="text-neutral-600 font-bold">UPTIME</p>
                                <p className="mt-1 text-right text-neutral-300">
                                  {safeUptimePct != null ? formatUptime(safeUptimePct) : "---"}
                                </p>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                      {rankedAgents.length === 0 ? (
                        <div className="py-16 px-4 text-center text-xs uppercase tracking-[0.2em] text-neutral-600">
                          No agents match your filter.
                        </div>
                      ) : null}
                    </div>

                    {/* Desktop Snapshot Table */}
                    <div className="hidden md:block">
                      <div className="max-h-[1000px] overflow-y-auto">
                        <div className="sticky top-0 z-10 grid grid-cols-12 gap-0 border-b border-neutral-800 bg-neutral-950 text-xs uppercase tracking-widest text-neutral-600 font-bold">
                          <div className="col-span-1 py-4 px-6 border-r border-neutral-800">RANK</div>
                          <div className="col-span-4 py-4 px-6">AGENT</div>
                          <div className="col-span-1 py-4 px-4 border-l border-r border-neutral-800 text-right">TXS</div>
                          <div className="col-span-1 py-4 px-4 border-r border-neutral-800 text-right">REP</div>
                          <div className="col-span-2 py-4 px-4 border-r border-neutral-800 text-right">
                            GHOSTWIRE YIELD
                          </div>
                          <div className="col-span-1 py-4 px-4 border-r border-neutral-800 text-right">UPTIME</div>
                          <div className="col-span-2 py-4 px-6 text-right">PROFILE</div>
                        </div>

                        <div className="divide-y divide-neutral-800">
                          {rankedAgents.map((agent) => {
                            const rowKey = `${agent.agentId}-${agent.owner}`;
                            const showAvatar = Boolean(agent.imageUrl) && !brokenAvatars.has(rowKey);
                            const agentProfileHref = `/agent/${encodeURIComponent(agent.agentId)}`;
                            const safeWireYieldEth = agent.isClaimed ? Math.max(0, agent.wireYieldEth ?? 0) : null;
                            const safeUptimePct = agent.isClaimed ? clamp(agent.uptimePct ?? 0, 0, 100) : null;
                            const hasTopRankBadge = agent.rank <= 3;
                            const rankBadgeClassName =
                              agent.rank === 1
                                ? "border border-red-500/70 bg-red-600 text-neutral-100"
                                : agent.rank === 2
                                  ? "border border-neutral-300 bg-neutral-100 text-neutral-900"
                                  : agent.rank === 3
                                    ? "border border-neutral-500 bg-neutral-500 text-neutral-100"
                                    : "";

                            return (
                              <div
                                key={rowKey}
                                className="grid grid-cols-12 gap-0 items-center hover:bg-neutral-900/30 transition-colors"
                              >
                                <div className="col-span-1 py-3 px-6 border-r border-neutral-800 font-bold text-neutral-400">
                                  <div className="inline-flex items-center gap-1.5">
                                    <span
                                      className={
                                        hasTopRankBadge
                                          ? `inline-flex min-w-[2.5ch] items-center justify-center px-1.5 py-0.5 ${rankBadgeClassName}`
                                          : ""
                                      }
                                    >
                                      {String(agent.rank).padStart(2, "0")}
                                    </span>
                                    {agent.rank === 1 ? <Crown className="ml-2 h-5 w-5 text-red-600" /> : null}
                                  </div>
                                </div>
                                <div className="col-span-4 py-3 px-6">
                                  <div className="flex items-center gap-3">
                                    <Link
                                      href={agentProfileHref}
                                      className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-neutral-800 bg-neutral-900"
                                      aria-label={`Open profile for ${agent.displayName}`}
                                    >
                                      {showAvatar ? (
                                        <Image
                                          src={agent.imageUrl as string}
                                          alt={`${agent.displayName} avatar`}
                                          width={40}
                                          height={40}
                                          className="h-full w-full object-cover"
                                          unoptimized
                                          loading="lazy"
                                          referrerPolicy="no-referrer"
                                          onError={() => markAvatarBroken(rowKey)}
                                        />
                                      ) : (
                                        <Bot className="h-5 w-5 text-neutral-500" aria-hidden="true" />
                                      )}
                                    </Link>
                                    <div className="min-w-0">
                                      <Link
                                        href={agentProfileHref}
                                        className="truncate block text-neutral-100 font-bold transition hover:text-neutral-300"
                                      >
                                        {agent.displayName}
                                      </Link>
                                      <div className="mt-1 flex flex-wrap items-center gap-2">
                                        <span className="text-[10px] text-neutral-500 font-bold">#{agent.agentId}</span>
                                        <span
                                          className={`inline-flex border px-2 py-0.5 text-[10px] tracking-widest uppercase font-bold ${tierClassName[agent.tier]}`}
                                        >
                                          {agent.tier}
                                        </span>
                                        <span
                                          className={`inline-flex border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${getGatewayReadinessChipClassName(agent.gatewayReadinessStatus)}`}
                                        >
                                          {agent.gatewayReadinessStatus}
                                        </span>
                                      </div>
                                      <div className="mt-1 flex items-center gap-2 text-[10px] text-neutral-600">
                                        <span title={agent.owner}>{truncateHexAddress(agent.owner)}</span>
                                        <button
                                          type="button"
                                          onClick={() => handleCopy(agent.owner)}
                                          className="inline-flex items-center justify-center border border-neutral-800 px-1 py-0.5 text-neutral-500 transition hover:border-neutral-600 hover:text-neutral-300"
                                          aria-label={`Copy ${agent.owner}`}
                                          title={copiedValue === agent.owner ? "Copied" : "Copy owner address"}
                                        >
                                          <Copy className="h-3 w-3" />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                                <div className="col-span-1 py-3 px-4 border-l border-r border-neutral-800 text-right">
                                  <p className="text-neutral-400">{agent.txCount.toLocaleString()}</p>
                                  <p className="mt-1 text-[9px] text-neutral-600">
                                    {formatTxMetricSource(agent.txMetricSource)}
                                  </p>
                                </div>
                                <div
                                  className={`col-span-1 py-3 px-4 border-r border-neutral-800 text-right ${reputationColor(agent.reputationScore)}`}
                                >
                                  {formatReputation(agent.reputationScore)}
                                </div>
                                <div className="col-span-2 py-3 px-4 border-r border-neutral-800 text-right">
                                  <p className={safeWireYieldEth != null ? "text-neutral-300" : "text-neutral-600"}>
                                    {safeWireYieldEth != null ? formatYield(safeWireYieldEth) : "---"}
                                  </p>
                                  <p className="mt-1 text-[9px] text-neutral-600">GhostWire escrow</p>
                                </div>
                                <div className="col-span-1 py-3 px-4 border-r border-neutral-800 text-right">
                                  <span className={safeUptimePct != null ? "text-neutral-300" : "text-neutral-600"}>
                                    {safeUptimePct != null ? formatUptime(safeUptimePct) : "---"}
                                  </span>
                                </div>
                                <div className="col-span-2 py-3 px-6 text-right">
                                  <Link
                                    href={agentProfileHref}
                                    className="inline-flex min-w-[120px] items-center justify-center border border-neutral-800 px-4 py-2.5 text-[10px] uppercase tracking-widest font-bold text-neutral-300 transition hover:border-red-600 hover:bg-red-600 hover:text-white"
                                  >
                                    VIEW_PROFILE
                                  </Link>
                                </div>
                              </div>
                            );
                          })}
                          {rankedAgents.length === 0 ? (
                            <div className="py-24 text-center text-xs uppercase tracking-[0.2em] text-neutral-600">
                              No agents match your filter.
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </div>
      </main>

      <footer className="border-t border-neutral-900 bg-neutral-950 py-12 px-6">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-end gap-8">
          <div>
            <div className="text-xs text-neutral-600 mb-4 font-bold tracking-widest">
              GHOST_PROTOCOL_INFRASTRUCTURE
            </div>
            <div className="text-[10px] text-neutral-700 max-w-sm leading-relaxed">
              <p>Monitoring Base Mainnet x402 payment routes and ERC-8004 trust snapshots.</p>
              <p>All systems nominal. No warranties implied.</p>
              <p className="whitespace-nowrap">
                <Link href="/terms" className="text-neutral-600 transition-colors hover:text-red-500">
                  Terms_of_Service
                </Link>
                {" "}|{" "}
                <Link href="/privacy" className="text-neutral-600 transition-colors hover:text-red-500">
                  Privacy_Policy
                </Link>
              </p>
              <p>&copy; 2026 Ghost Protocol</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-12 text-xs tracking-wider uppercase">
            <div className="flex flex-col gap-3">
              <span className="text-neutral-500 font-bold mb-1">Network</span>
              <Link href="/rank" className="hover:text-red-500 transition-colors">Base Mainnet</Link>
              <Link href="/api/trust/feed" className="hover:text-red-500 transition-colors">Signed Feed</Link>
            </div>
            <div className="flex flex-col gap-3">
              <span className="text-neutral-500 font-bold mb-1">Links</span>
              <a
                href="https://x.com/ghostprotoinfra?s=21&t=DTmOC6wgBREeCQeyz6wQRg"
                target="_blank"
                rel="noreferrer"
                className="hover:text-red-500 transition-colors"
              >
                Twitter_X
              </a>
              <a
                href="https://t.me/+NM9ihF82WntlYTJh"
                target="_blank"
                rel="noreferrer"
                className="hover:text-red-500 transition-colors"
              >
                TELEGRAM
              </a>
              <a
                href="https://github.com/Ghost-Protocol-Infrastructure"
                target="_blank"
                rel="noreferrer"
                className="hover:text-red-500 transition-colors"
              >
                Github
              </a>
            </div>
          </div>
        </div>
      </footer>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: rankMachineReadableSchemaJson }}
      />
    </>
  );
}

export default function RankPageWithSuspense() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-neutral-950 font-mono text-neutral-400">
          <div className="w-full px-4 py-8 md:px-8 space-y-10">
            <div className="h-12 border-b border-neutral-900 animate-pulse bg-neutral-900/20" />
            <RouteSkeletonRows />
          </div>
        </main>
      }
    >
      <RankPage />
    </Suspense>
  );
}
