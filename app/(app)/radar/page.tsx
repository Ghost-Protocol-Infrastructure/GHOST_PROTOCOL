"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Copy, Radar, Search, ShieldAlert } from "lucide-react";
import TerminalHeader from "@/components/TerminalHeader";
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
  formatUptimePct,
  formatUsdcAtomic,
  formatWalletTenure,
  getHealthBadgeClassName,
  getPayToBadgeClassName,
  truncateHexAddress,
} from "@/lib/x402-format";

type RouteStatusFilter = "ALL" | RouteHealthStatus;
type RouteMethodFilter = "ALL" | "GET" | "POST";

const NOMINATE_ROUTE_ISSUE_URL =
  "https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/issues/new?template=nominate-x402-route.yml";

type TrustFeedApiResponse = {
  ok: boolean;
  source: "remote_static" | "bundled_static" | "empty_bootstrap";
  isExpired: boolean;
  ageSeconds: number;
  artifact: GhostRouteFeedArtifact;
};

const ROUTE_STATUS_FILTERS: RouteStatusFilter[] = [
  "ALL",
  "OBSERVED_OK",
  "PAYEE_ROTATED",
  "PRICE_SPIKE",
  "UNREACHABLE",
  "INVALID_CHALLENGE",
];

const ROUTE_METHOD_FILTERS: RouteMethodFilter[] = ["ALL", "GET", "POST"];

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

export default function RadarPage() {
  const [feedData, setFeedData] = useState<TrustFeedApiResponse | null>(null);
  const [isLoadingFeed, setIsLoadingFeed] = useState<boolean>(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [routeSearch, setRouteSearch] = useState<string>("");
  const [routeStatusFilter, setRouteStatusFilter] = useState<RouteStatusFilter>("ALL");
  const [routeMethodFilter, setRouteMethodFilter] = useState<RouteMethodFilter>("ALL");
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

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

  const filteredRoutes = useMemo<GhostRouteFeedEntry[]>(() => {
    const routes = feedData?.artifact?.payload?.routes ?? [];
    const needle = routeSearch.trim().toLowerCase();

    return routes
      .filter((entry) => {
        if (routeStatusFilter !== "ALL" && entry.healthStatus !== routeStatusFilter) {
          return false;
        }
        if (routeMethodFilter !== "ALL" && entry.method.toUpperCase() !== routeMethodFilter) {
          return false;
        }
        if (!needle) return true;
        return (
          entry.canonicalUrl.toLowerCase().includes(needle) ||
          (entry.title?.toLowerCase().includes(needle) ?? false) ||
          (entry.currentPayTo?.toLowerCase().includes(needle) ?? false)
        );
      })
      .sort((a, b) => {
        const orderDelta = HEALTH_SORT_ORDER[a.healthStatus] - HEALTH_SORT_ORDER[b.healthStatus];
        if (orderDelta !== 0) return orderDelta;
        return a.canonicalUrl.localeCompare(b.canonicalUrl);
      });
  }, [feedData, routeSearch, routeStatusFilter, routeMethodFilter]);

  const radarMachineReadableSchemaJson = useMemo(() => {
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
      url: "https://www.ghostprotocol.cc/radar",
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
        "https://www.ghostprotocol.cc/inspector",
        "https://www.ghostprotocol.cc/api/trust/feed",
        "https://www.ghostprotocol.cc/api/trust/lookup",
        "https://www.ghostprotocol.cc/api/trust/probe",
        "https://www.ghostprotocol.cc/api/trust/badge",
        "https://www.ghostprotocol.cc/api/mcp/read-only",
        "https://www.ghostprotocol.cc/.well-known/mcp.json",
        "https://www.ghostprotocol.cc/.well-known/ai-plugin.json",
        "https://www.ghostprotocol.cc/openapi.json",
        "https://www.ghostprotocol.cc/llms.txt",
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

  const payload = feedData?.artifact?.payload ?? null;

  return (
    <>
      <main className="min-h-screen relative z-[50] font-mono text-neutral-400 bg-neutral-950 [background-image:none]">
        <div className="w-full px-4 py-8 md:px-8 space-y-10">
          <TerminalHeader title="ghost_radar // LIVE BASE X402 ROUTE RADAR" />

          {/* Radar Status Header */}
          <section className="flex flex-col gap-4 border-b border-neutral-800 pb-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center gap-2 border border-red-600 bg-red-600 px-4 py-3 text-xs font-bold uppercase tracking-[0.18em] text-white">
                <Radar className="h-3.5 w-3.5" />
                {"[ LIVE x402 ROUTES ]"}
              </div>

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
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[10px] uppercase tracking-[0.16em]">
              <a
                href={NOMINATE_ROUTE_ISSUE_URL}
                target="_blank"
                rel="noreferrer"
                className="border border-red-900/70 bg-red-950/20 px-3 py-2 font-bold text-red-300 transition hover:border-red-600 hover:bg-red-600 hover:text-white"
              >
                {"//NOMINATE_X402_ROUTE"}
              </a>
              <Link
                href="/inspector"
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
                  placeholder="SEARCH_URL_TITLE_OR_PAYTO_WALLET..."
                  className="w-full border border-neutral-800 bg-neutral-950 pl-10 pr-4 py-3 text-xs font-bold tracking-widest text-neutral-200 placeholder:text-neutral-700 focus:outline-none focus:border-red-600 transition-all rounded-none uppercase"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center border border-neutral-800 bg-neutral-950">
                  {ROUTE_METHOD_FILTERS.map((methodOption) => {
                    const active = routeMethodFilter === methodOption;
                    return (
                      <button
                        key={methodOption}
                        type="button"
                        onClick={() => setRouteMethodFilter(methodOption)}
                        className={`px-2.5 py-2.5 text-[10px] font-bold uppercase tracking-[0.15em] transition ${
                          active
                            ? "bg-neutral-100 text-neutral-950"
                            : "text-neutral-500 hover:text-neutral-200"
                        }`}
                      >
                        {methodOption}
                      </button>
                    );
                  })}
                </div>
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
                              href={`/inspector?route=${encodeURIComponent(entry.canonicalUrl)}`}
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
                              <div className="text-neutral-600 uppercase font-bold">PayTo / Handshake Health</div>
                              <div className="mt-1 text-neutral-300">
                                {truncateHexAddress(entry.currentPayTo)}
                              </div>
                              <div className="mt-0.5 text-neutral-500">
                                {formatWalletTenure(entry.payToFirstSeenAt)} · 7d uptime{" "}
                                {formatUptimePct(entry.uptime7dPct)}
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
                                <div className="text-[10px] text-neutral-500">
                                  {formatWalletTenure(entry.payToFirstSeenAt)}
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
                                <div className="text-[10px] text-neutral-500">
                                  7d uptime: <span className="text-neutral-300 font-bold">{formatUptimePct(entry.uptime7dPct)}</span>
                                  {typeof entry.totalAttempts7d === "number" && entry.totalAttempts7d > 0
                                    ? ` (${entry.totalAttempts7d} probes)`
                                    : ""}
                                </div>
                              </div>

                              <div className="col-span-1 py-3.5 px-4 text-right">
                                <Link
                                  href={`/inspector?route=${encodeURIComponent(entry.canonicalUrl)}`}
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
        </div>
      </main>

      <footer className="border-t border-neutral-900 bg-neutral-950 py-12 px-6">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-end gap-8">
          <div>
            <div className="text-xs text-neutral-600 mb-4 font-bold tracking-widest">
              GHOST_PROTOCOL_INFRASTRUCTURE
            </div>
            <div className="text-[10px] text-neutral-700 max-w-sm leading-relaxed">
              <p>Monitoring Base Mainnet x402 payment routes and pre-flight trust signals.</p>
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
              <Link href="/radar" className="hover:text-red-500 transition-colors">Base Mainnet</Link>
              <Link href="/api/trust/feed" className="hover:text-red-500 transition-colors">Signed Feed</Link>
              <Link href="/guides/x402-agent-payment-security" className="hover:text-red-500 transition-colors">x402_Security_Guide</Link>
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
        dangerouslySetInnerHTML={{ __html: radarMachineReadableSchemaJson }}
      />
    </>
  );
}
