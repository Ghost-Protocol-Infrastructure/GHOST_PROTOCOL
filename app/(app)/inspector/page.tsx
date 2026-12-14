"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  Check,
  Copy,
  ExternalLink,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import TerminalHeader from "@/components/TerminalHeader";
import type {
  GhostRouteFeedArtifact,
  GhostRouteFeedEntry,
  LiveX402ProbeReport,
} from "@/lib/x402-route-feed-types";
import {
  computeRecommendedSpendCapAtomic,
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

type IntegrationTab = "sdk" | "mcp" | "wire" | "badge";

type TrustFeedApiResponse = {
  ok: boolean;
  source: "remote_static" | "bundled_static" | "empty_bootstrap";
  isExpired: boolean;
  ageSeconds: number;
  artifact: GhostRouteFeedArtifact;
};

type TrustLookupApiResponse = {
  ok: boolean;
  feedSequence?: number;
  feedIssuedAt?: string;
  feedExpiresAt?: string;
  feedIsExpired?: boolean;
  feedAgeSeconds?: number;
  exactCanonicalUrl?: string | null;
  matchCount?: number;
  matches?: GhostRouteFeedEntry[];
  error?: string;
};

const GHOSTWIRE_MAINNET_ADDRESS = "0xCA0c1834c5Ab5cb3778C36649cCBF76879780623";
const GHOSTWIRE_DOC_URL =
  "https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/blob/main/docs/developer-portal/ghostwire.md";
const NOMINATE_ROUTE_ISSUE_URL =
  "https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/issues/new?template=nominate-x402-route.yml";

function RouteInspectorContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const initialRouteParam = searchParams.get("route")?.trim() || searchParams.get("q")?.trim() || "";

  // ── Static Feed Metadata (Zero Neon DB queries) ────────────────────────────
  const [feedMeta, setFeedMeta] = useState<TrustFeedApiResponse | null>(null);
  const [isLoadingFeedMeta, setIsLoadingFeedMeta] = useState<boolean>(true);

  // ── Route Lookup State (Zero Neon DB queries) ──────────────────────────────
  const [queryInput, setQueryInput] = useState<string>(initialRouteParam);
  const [activeQuery, setActiveQuery] = useState<string>(initialRouteParam);
  const [lookupResult, setLookupResult] = useState<TrustLookupApiResponse | null>(null);
  const [isLookingUp, setIsLookingUp] = useState<boolean>(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // ── Live Unauthenticated HTTP 402 Probe State (Zero DB) ───────────────────
  const [liveProbeReport, setLiveProbeReport] = useState<LiveX402ProbeReport | null>(null);
  const [isLiveProbing, setIsLiveProbing] = useState<boolean>(false);
  const [liveProbeError, setLiveProbeError] = useState<string | null>(null);

  // ── Integration Hub & Copy Feedback ────────────────────────────────────────
  const [integrationTab, setIntegrationTab] = useState<IntegrationTab>("sdk");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Load static feed metadata once
  useEffect(() => {
    let isActive = true;
    const loadFeed = async () => {
      setIsLoadingFeedMeta(true);
      try {
        const res = await fetch("/api/trust/feed", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as TrustFeedApiResponse;
        if (isActive) setFeedMeta(json);
      } catch {
        // Keep null metadata; lookup still works independently
      } finally {
        if (isActive) setIsLoadingFeedMeta(false);
      }
    };
    void loadFeed();
    return () => {
      isActive = false;
    };
  }, []);

  const runLookup = useCallback(async (rawTerm: string) => {
    const trimmed = rawTerm.trim();
    if (!trimmed) {
      setLookupResult(null);
      setLookupError(null);
      setActiveQuery("");
      return;
    }

    setIsLookingUp(true);
    setLookupError(null);
    setActiveQuery(trimmed);

    try {
      const res = await fetch(`/api/trust/lookup?route=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as TrustLookupApiResponse;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `Lookup returned HTTP ${res.status}`);
      }
      setLookupResult(json);
    } catch (err) {
      setLookupResult(null);
      setLookupError(err instanceof Error ? err.message : "Failed to inspect route.");
    } finally {
      setIsLookingUp(false);
    }
  }, []);

  const runLiveProbe = useCallback(async (rawUrl: string, method?: "GET" | "POST") => {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      setLiveProbeError("Enter an HTTPS x402 endpoint URL to run a live handshake probe.");
      setLiveProbeReport(null);
      return;
    }

    setIsLiveProbing(true);
    setLiveProbeError(null);
    try {
      const qs = new URLSearchParams({ url: trimmed });
      if (method) qs.set("method", method);
      const res = await fetch(`/api/trust/probe?${qs.toString()}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as LiveX402ProbeReport & {
        error?: string;
        retryAfterSeconds?: number;
      };
      if (!res.ok) {
        if (res.status === 429) {
          const retrySec = json.retryAfterSeconds ?? 60;
          throw new Error(json.error || `Rate limited (429). Retry in ${retrySec}s.`);
        }
        throw new Error(json.error || `Live probe failed with HTTP ${res.status}`);
      }
      setLiveProbeReport(json);
    } catch (err) {
      setLiveProbeReport(null);
      setLiveProbeError(err instanceof Error ? err.message : "Failed to run live 402 probe.");
    } finally {
      setIsLiveProbing(false);
    }
  }, []);

  // Auto-run lookup if URL has ?route= or ?q=
  useEffect(() => {
    if (initialRouteParam) {
      setQueryInput(initialRouteParam);
      void runLookup(initialRouteParam);
    }
  }, [initialRouteParam, runLookup]);

  const handleSubmitLookup = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = queryInput.trim();
    setLiveProbeReport(null);
    setLiveProbeError(null);
    const params = new URLSearchParams(searchParams.toString());
    if (trimmed) {
      params.set("route", trimmed);
      params.delete("q");
    } else {
      params.delete("route");
      params.delete("q");
    }
    const nextQuery = params.toString();
    router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false });
    void runLookup(trimmed);
  };

  const handleLiveProbeFromForm = () => {
    const trimmed = queryInput.trim();
    if (!trimmed) {
      setLiveProbeError("Enter an HTTPS x402 endpoint URL to run a live handshake probe.");
      return;
    }
    const params = new URLSearchParams(searchParams.toString());
    params.set("route", trimmed);
    params.delete("q");
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    void runLookup(trimmed);
    void runLiveProbe(trimmed);
  };

  const handleSelectExampleRoute = (canonicalUrl: string) => {
    setQueryInput(canonicalUrl);
    setLiveProbeReport(null);
    setLiveProbeError(null);
    const params = new URLSearchParams(searchParams.toString());
    params.set("route", canonicalUrl);
    params.delete("q");
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    void runLookup(canonicalUrl);
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      setCopiedKey(null);
    }
  };

  const exampleLiveRoutes = useMemo(() => {
    const routes = feedMeta?.artifact?.payload?.routes ?? [];
    return routes.filter((r) => r.healthStatus === "OBSERVED_OK").slice(0, 3);
  }, [feedMeta]);

  const inspectedSampleUrl =
    liveProbeReport?.canonicalUrl ||
    lookupResult?.matches?.[0]?.canonicalUrl ||
    exampleLiveRoutes[0]?.canonicalUrl ||
    "https://api.example.com/v1/x402-resource";

  const inspectedPriceAtomic =
    liveProbeReport?.liveOffer?.priceAtomic ??
    lookupResult?.matches?.[0]?.latestPriceAtomic ??
    null;

  const recommendedSpendCap = useMemo(
    () => computeRecommendedSpendCapAtomic(inspectedPriceAtomic),
    [inspectedPriceAtomic],
  );

  const inspectedMethod =
    liveProbeReport?.methodAttempted ??
    (lookupResult?.matches?.[0]?.method?.toUpperCase() === "POST" ? "POST" : "GET");

  const guardFetchInvocation =
    inspectedMethod === "POST"
      ? `const response = await guardedFetch("${inspectedSampleUrl}", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({}),\n  });`
      : `const response = await guardedFetch("${inspectedSampleUrl}");`;

  const sdkSnippet = `import { createGhostGuardedFetch, GhostGuardBlockedError } from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  privateKey: process.env.AGENT_PRIVATE_KEY as \`0x\${string}\`,
  pinnedIssuerAddress: "0x64791187b139098ecdb221c189321611730a543f",
  mode: "enforce", // or "shadow" for dry-run telemetry
  maxTotalSpendAtomic: ${recommendedSpendCap.literal}, // ${recommendedSpendCap.formattedUsdc} per-call hard cap${recommendedSpendCap.isAutoCalibrated ? " (1.5x auto-calibrated)" : ""}
});

try {
  ${guardFetchInvocation}
  const data = await response.json();
} catch (error) {
  if (error instanceof GhostGuardBlockedError) {
    console.error(
      "Blocked before signing:",
      error.evaluation.decision,
      error.evaluation.reasonCodes,
    );
  }
}`;

  const mcpSnippet = `// 1. Discovery manifest (add to your MCP client — v0.5.0)
// https://www.ghostprotocol.cc/.well-known/mcp.json

// 2. Zero-DB cached baseline check (POST https://www.ghostprotocol.cc/api/mcp/read-only)
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "check_x402_route",
    "arguments": {
      "route": "${inspectedSampleUrl}"
    }
  }
}

// 3. Live on-demand unauthenticated HTTP 402 handshake probe
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "probe_x402_route",
    "arguments": {
      "url": "${inspectedSampleUrl}"
    }
  }
}`;

  const wireSnippet = `// GhostWire (ERC-8183 AgenticCommerce) on Base Mainnet (Chain ID 8453)
// Contract: ${GHOSTWIRE_MAINNET_ADDRESS}
// Hosted operator admissions are paused by default; use direct on-chain ERC-8183 calls
// for opt-in client-funded escrow and merchant deliverables.
// Reference: ${GHOSTWIRE_DOC_URL}`;

  const encodedSampleRoute = encodeURIComponent(inspectedSampleUrl);
  const badgePreviewSrc = `/api/trust/badge?route=${encodedSampleRoute}`;
  const badgeMarkdownSnippet = `[![Ghost Radar x402 Status](https://www.ghostprotocol.cc/api/trust/badge?route=${encodedSampleRoute})](https://www.ghostprotocol.cc/inspector?route=${encodedSampleRoute})`;

  const payload = feedMeta?.artifact?.payload ?? null;
  const verification = feedMeta?.artifact?.verification ?? null;

  return (
    <main className="min-h-screen font-mono text-neutral-400 bg-neutral-950 [background-image:none]">
      <div className="mx-auto max-w-6xl px-4 py-8 md:px-8 space-y-10">
        <TerminalHeader title="ghost_guard // PRE-FLIGHT ROUTE INSPECTOR" />

        {/* ── 1. STATELESS PRE-FLIGHT ROUTE INSPECTOR (ZERO DB) ── */}
        <section className="border border-neutral-800 bg-neutral-950">
          <div className="flex flex-col gap-3 border-b border-neutral-800 px-6 py-5 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-neutral-100">
                <ShieldCheck className="h-4 w-4 text-red-500" />
                Pre-Flight x402 Route Inspector
              </div>
              <p className="mt-1 text-xs text-neutral-500">
                Inspect Base Mainnet x402 endpoints against Ghost&apos;s EIP-191 signed static route feed. Zero database queries, zero wallet custody.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-[0.16em]">
              <span
                className={`inline-flex items-center gap-1.5 border px-2.5 py-1 font-bold ${
                  isLoadingFeedMeta
                    ? "border-neutral-800 text-neutral-500"
                    : feedMeta?.isExpired
                      ? "border-amber-700/60 bg-amber-950/20 text-amber-300"
                      : "border-emerald-900/50 bg-emerald-950/20 text-emerald-300"
                }`}
              >
                {isLoadingFeedMeta
                  ? "LOADING FEED..."
                  : payload
                    ? `SEQ #${payload.sequence} · ${formatAgeSeconds(feedMeta?.ageSeconds)}`
                    : "FEED OFFLINE"}
              </span>
              <Link
                href="/radar"
                className="border border-neutral-800 px-2.5 py-1 text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
              >
                ALL ROUTES
              </Link>
            </div>
          </div>

          <div className="p-6 space-y-6">
            <form onSubmit={handleSubmitLookup} className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-600" />
                <input
                  type="text"
                  value={queryInput}
                  onChange={(event) => setQueryInput(event.target.value)}
                  placeholder="https://... or search by host or payTo wallet address"
                  className="w-full border border-neutral-800 bg-neutral-950 pl-10 pr-4 py-3 text-xs text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-red-600 transition-colors"
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="submit"
                  disabled={isLookingUp}
                  className="px-6 py-3 bg-neutral-100 text-neutral-950 text-xs font-bold uppercase tracking-[0.18em] transition hover:bg-red-600 hover:text-white disabled:opacity-50"
                >
                  {isLookingUp ? "INSPECTING..." : "//INSPECT_ROUTE"}
                </button>
                <button
                  type="button"
                  disabled={isLiveProbing || !queryInput.trim()}
                  onClick={handleLiveProbeFromForm}
                  className="inline-flex items-center justify-center gap-2 border border-red-700/80 bg-red-950/30 px-5 py-3 text-xs font-bold uppercase tracking-[0.16em] text-red-200 transition hover:border-red-500 hover:bg-red-600 hover:text-white disabled:opacity-40"
                >
                  <Activity className="h-3.5 w-3.5" />
                  {isLiveProbing ? "PROBING_402..." : "//LIVE_PROBE_NOW"}
                </button>
              </div>
            </form>

            {/* Quick-pick live routes */}
            {exampleLiveRoutes.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 text-[10px]">
                <span className="uppercase tracking-[0.16em] text-neutral-600 font-bold">
                  LIVE SAMPLES:
                </span>
                {exampleLiveRoutes.map((route) => {
                  const { host, path } = formatRouteHostPath(route.canonicalUrl);
                  return (
                    <button
                      key={route.routeKey}
                      type="button"
                      onClick={() => handleSelectExampleRoute(route.canonicalUrl)}
                      className="border border-neutral-800 bg-neutral-900/40 px-2.5 py-1 text-neutral-400 transition hover:border-red-600 hover:text-neutral-100"
                    >
                      {host}
                      {path.length > 26 ? `${path.slice(0, 26)}...` : path}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Live Unauthenticated HTTP 402 Handshake vs. Signed Baseline Panel */}
            {isLiveProbing ? (
              <div className="border border-red-900/50 bg-neutral-900/40 p-5 space-y-3 animate-pulse">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-red-300">
                  <Activity className="h-4 w-4" />
                  Executing Live Unauthenticated HTTP 402 Handshake...
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div className="h-20 bg-neutral-900/70" />
                  <div className="h-20 bg-neutral-900/70" />
                  <div className="h-20 bg-neutral-900/70" />
                </div>
              </div>
            ) : liveProbeError ? (
              <div className="border border-red-900/60 bg-red-950/20 p-4 text-xs text-red-300">
                <span className="font-bold uppercase tracking-[0.16em]">Live Probe Error: </span>
                {liveProbeError}
              </div>
            ) : liveProbeReport ? (
              <section className="border border-red-900/60 bg-neutral-900/35 p-5 space-y-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between border-b border-neutral-800 pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Activity className="h-4 w-4 text-red-500" />
                      <span className="text-xs font-bold uppercase tracking-[0.18em] text-neutral-100">
                        {liveProbeReport.probeLabel} vs. Signed Baseline
                      </span>
                      <span
                        className={`border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${
                          liveProbeReport.ok
                            ? "border-emerald-900/60 bg-emerald-950/30 text-emerald-300"
                            : "border-rose-900/60 bg-rose-950/30 text-rose-300"
                        }`}
                      >
                        {liveProbeReport.ok
                          ? `HTTP ${liveProbeReport.httpStatus} · ${liveProbeReport.latencyMs}ms`
                          : liveProbeReport.errorCode || "PROBE_FAILED"}
                      </span>
                    </div>
                    <div className="text-[11px] text-neutral-500 break-all">
                      {liveProbeReport.canonicalUrl || liveProbeReport.requestedUrl} · Method:{" "}
                      <span className="text-neutral-300 font-bold">{liveProbeReport.methodAttempted}</span>
                      {liveProbeReport.retriedWithPost ? " (auto-retried via POST)" : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] uppercase tracking-widest">
                    {liveProbeReport.comparison.anomalyFlags.length === 0 && liveProbeReport.ok ? (
                      <span className="border border-emerald-900/60 bg-emerald-950/25 px-2.5 py-1 font-bold text-emerald-300">
                        MATCHES SIGNED BASELINE
                      </span>
                    ) : (
                      liveProbeReport.comparison.anomalyFlags.map((flag) => (
                        <span
                          key={flag}
                          className={`border px-2 py-1 font-bold ${
                            flag === "PAYEE_MISMATCH_VS_BASELINE" ||
                            flag === "LIVE_PRICE_SPIKE_VS_7D_MEDIAN"
                              ? "border-red-700/70 bg-red-950/40 text-red-300"
                              : "border-amber-700/70 bg-amber-950/30 text-amber-300"
                          }`}
                        >
                          {flag}
                        </span>
                      ))
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
                  <div className="border border-neutral-800 bg-neutral-950 p-3.5 space-y-1.5">
                    <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                      Live Unauthenticated HTTP 402 Handshake
                    </p>
                    {liveProbeReport.liveOffer ? (
                      <>
                        <p className="text-base font-bold text-neutral-100">
                          {formatUsdcAtomic(liveProbeReport.liveOffer.priceAtomic)}
                        </p>
                        <div className="flex items-center gap-1.5 text-[11px] text-neutral-300">
                          <span title={liveProbeReport.liveOffer.payTo}>
                            payTo: {truncateHexAddress(liveProbeReport.liveOffer.payTo)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy("live-payto", liveProbeReport.liveOffer!.payTo)
                            }
                            className="inline-flex items-center border border-neutral-800 px-1 py-0.5 text-neutral-500 hover:border-neutral-600 hover:text-neutral-200"
                            title="Copy live payTo address"
                          >
                            {copiedKey === "live-payto" ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                        <p className="text-[10px] text-neutral-500">
                          x402 v{liveProbeReport.liveOffer.x402Version} · {liveProbeReport.liveOffer.networkLabel} ·{" "}
                          {liveProbeReport.liveOffer.asset}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-rose-300">
                        No valid Base USDC x402 offer returned ({liveProbeReport.errorCode ?? "UNREACHABLE"}
                        {liveProbeReport.httpStatus != null ? ` · HTTP ${liveProbeReport.httpStatus}` : ""}).
                      </p>
                    )}
                  </div>

                  <div className="border border-neutral-800 bg-neutral-950 p-3.5 space-y-1.5">
                    <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                      Signed Feed Baseline (Seq #{liveProbeReport.baseline.feedSequence})
                    </p>
                    {liveProbeReport.baseline.route ? (
                      <>
                        <p className="text-base font-bold text-neutral-200">
                          {formatUsdcAtomic(liveProbeReport.baseline.route.latestPriceAtomic)}
                        </p>
                        <p className="text-[11px] text-neutral-400">
                          payTo: {truncateHexAddress(liveProbeReport.baseline.route.currentPayTo)} (
                          {liveProbeReport.baseline.route.payToStatus})
                        </p>
                        <p className="text-[10px] text-neutral-500">
                          7d median: {formatUsdcAtomic(liveProbeReport.baseline.route.median7dPriceAtomic)} ·{" "}
                          {formatWalletTenure(liveProbeReport.baseline.route.payToFirstSeenAt)}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-amber-300">
                        Not indexed in signed feed seq #{liveProbeReport.baseline.feedSequence}.
                      </p>
                    )}
                  </div>

                  <div className="border border-neutral-800 bg-neutral-950 p-3.5 space-y-1.5">
                    <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                      Side-by-Side Delta
                    </p>
                    <p className="text-xs">
                      PayTo Match:{" "}
                      <span
                        className={`font-bold ${
                          liveProbeReport.comparison.payToMatchesBaseline === true
                            ? "text-emerald-300"
                            : liveProbeReport.comparison.payToMatchesBaseline === false
                              ? "text-red-400"
                              : "text-amber-300"
                        }`}
                      >
                        {liveProbeReport.comparison.payToMatchesBaseline === true
                          ? "MATCH"
                          : liveProbeReport.comparison.payToMatchesBaseline === false
                            ? "MISMATCH"
                            : "UNINDEXED"}
                      </span>
                    </p>
                    <p className="text-xs text-neutral-300">
                      Live Drift vs 7d Median:{" "}
                      <span className="font-bold">
                        {formatDriftBps(liveProbeReport.comparison.livePriceDriftVsMedianBps) ?? "---"}
                      </span>
                    </p>
                    <p className="text-[10px] text-neutral-500">
                      Probed {formatRelativeIsoAge(liveProbeReport.probedAt)}
                    </p>
                  </div>
                </div>

                <p className="text-[10px] text-neutral-500 border-t border-neutral-800 pt-2.5">
                  Live Unauthenticated HTTP 402 Handshake inspects current server challenge headers only—it never
                  signs payments, guarantees merchant delivery, or verifies wallet ownership.
                </p>
              </section>
            ) : null}

            {/* Lookup Results */}
            {isLookingUp ? (
              <div className="space-y-3 border border-neutral-800 p-4 animate-pulse">
                <div className="h-4 w-1/3 bg-neutral-900" />
                <div className="h-3 w-2/3 bg-neutral-900/70" />
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                  <div className="h-16 bg-neutral-900/60" />
                  <div className="h-16 bg-neutral-900/60" />
                  <div className="h-16 bg-neutral-900/60" />
                </div>
              </div>
            ) : lookupError ? (
              <div className="border border-red-900/60 bg-red-950/20 p-4 text-xs text-red-300">
                Lookup failed: {lookupError}
              </div>
            ) : lookupResult && activeQuery ? (
              lookupResult.matches && lookupResult.matches.length > 0 ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] uppercase tracking-[0.16em] text-neutral-500">
                    <span>
                      FOUND {lookupResult.matchCount ?? lookupResult.matches.length}{" "}
                      {(lookupResult.matchCount ?? lookupResult.matches.length) === 1 ? "MATCH" : "MATCHES"} IN FEED SEQ #
                      {lookupResult.feedSequence}
                    </span>
                    <span>
                      FEED OBSERVED {formatAgeSeconds(lookupResult.feedAgeSeconds)}
                      {lookupResult.feedIsExpired ? " (STALE)" : ""}
                    </span>
                  </div>

                  {lookupResult.matches.map((entry) => {
                    const driftLabel = formatDriftBps(entry.priceDriftBps);
                    return (
                      <article
                        key={entry.routeKey}
                        className="border border-neutral-800 bg-neutral-900/30 p-5 space-y-4"
                      >
                        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                          <div className="min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="text-base font-bold text-neutral-100">
                                {entry.title || formatRouteHostPath(entry.canonicalUrl).host}
                              </h2>
                              <span className="border border-neutral-700 bg-neutral-950 px-2 py-0.5 text-[10px] font-bold uppercase text-neutral-300">
                                {entry.method}
                              </span>
                              <span className="border border-neutral-800 bg-neutral-950 px-2 py-0.5 text-[10px] uppercase text-neutral-500">
                                x402 v{entry.x402Version} · {entry.scheme}
                              </span>
                              <span
                                className={`border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${getHealthBadgeClassName(entry.healthStatus)}`}
                              >
                                {entry.healthStatus}
                                {entry.healthStatus === "OBSERVED_OK" && entry.lastLatencyMs != null
                                  ? ` · ${entry.lastLatencyMs}ms`
                                  : ""}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 text-xs text-neutral-400 break-all">
                              <span>{entry.canonicalUrl}</span>
                              <button
                                type="button"
                                onClick={() => handleCopy(`url-${entry.routeKey}`, entry.canonicalUrl)}
                                className="shrink-0 inline-flex items-center border border-neutral-800 px-1.5 py-0.5 text-neutral-500 hover:border-neutral-600 hover:text-neutral-200"
                                title="Copy canonical URL"
                              >
                                {copiedKey === `url-${entry.routeKey}` ? (
                                  <Check className="h-3 w-3 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                            {entry.description ? (
                              <p className="text-xs text-neutral-500">{entry.description}</p>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            disabled={isLiveProbing}
                            onClick={() =>
                              void runLiveProbe(
                                entry.canonicalUrl,
                                entry.method.toUpperCase() === "POST" ? "POST" : "GET",
                              )
                            }
                            className="shrink-0 inline-flex items-center gap-1.5 border border-red-800/70 bg-red-950/25 px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-red-200 transition hover:border-red-500 hover:bg-red-600 hover:text-white disabled:opacity-50"
                          >
                            <Activity className="h-3 w-3" />
                            {isLiveProbing ? "PROBING..." : "LIVE_RECHECK_402"}
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
                          <div className="border border-neutral-800 bg-neutral-950 p-3.5 space-y-1">
                            <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                              Observed Payment Terms
                            </p>
                            <p className="text-base font-bold text-neutral-100">
                              {formatUsdcAtomic(entry.latestPriceAtomic)}
                            </p>
                            <p className="text-[11px] text-neutral-500">
                              7d median: {formatUsdcAtomic(entry.median7dPriceAtomic)}
                            </p>
                            {driftLabel ? (
                              <p
                                className={`text-[11px] font-bold ${
                                  entry.healthStatus === "PRICE_SPIKE" ? "text-red-400" : "text-neutral-400"
                                }`}
                              >
                                {driftLabel} ({entry.sampleCount7d} samples)
                              </p>
                            ) : null}
                          </div>

                          <div className="border border-neutral-800 bg-neutral-950 p-3.5 space-y-1.5">
                            <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                              PayTo Continuity
                            </p>
                            <div className="flex items-center gap-2">
                              <span
                                className={`border px-2 py-0.5 text-[10px] font-bold uppercase ${getPayToBadgeClassName(entry.payToStatus)}`}
                              >
                                {entry.payToStatus}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-neutral-300">
                              <span title={entry.currentPayTo ?? undefined}>
                                {truncateHexAddress(entry.currentPayTo)}
                              </span>
                              {entry.currentPayTo ? (
                                <button
                                  type="button"
                                  onClick={() => handleCopy(`payto-${entry.routeKey}`, entry.currentPayTo as string)}
                                  className="inline-flex items-center border border-neutral-800 px-1 py-0.5 text-neutral-500 hover:border-neutral-600 hover:text-neutral-200"
                                  title="Copy payTo address"
                                >
                                  {copiedKey === `payto-${entry.routeKey}` ? (
                                    <Check className="h-3 w-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              ) : null}
                            </div>
                            <p className="text-[11px] text-neutral-400">
                              Wallet tenure: <span className="text-neutral-200 font-bold">{formatWalletTenure(entry.payToFirstSeenAt)}</span>
                            </p>
                            {entry.previousPayTo ? (
                              <p className="text-[10px] text-amber-300">
                                Rotated from {truncateHexAddress(entry.previousPayTo)}
                                {entry.payToCooldownUntil
                                  ? ` · cooldown until ${new Date(entry.payToCooldownUntil).toLocaleString()}`
                                  : ""}
                              </p>
                            ) : null}
                          </div>

                          <div className="border border-neutral-800 bg-neutral-950 p-3.5 space-y-1">
                            <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                              Probe & Network Telemetry
                            </p>
                            <p className="text-neutral-300">
                              Chain: Base ({entry.chainId}) · {entry.asset}
                            </p>
                            <p className="text-[11px] text-neutral-400">
                              7d uptime: <span className="text-neutral-200 font-bold">{formatUptimePct(entry.uptime7dPct)}</span>
                              {typeof entry.totalAttempts7d === "number" && entry.totalAttempts7d > 0
                                ? ` (${entry.totalAttempts7d} probes)`
                                : ""}
                            </p>
                            <p className="text-[11px] text-neutral-500">
                              Last valid 402: {formatRelativeIsoAge(entry.lastValidObservationAt)}
                            </p>
                            <p className="text-[11px] text-neutral-500">
                              Last attempt: {formatRelativeIsoAge(entry.lastAttemptAt)}
                              {entry.lastHttpStatus != null ? ` (HTTP ${entry.lastHttpStatus})` : ""}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-start gap-2 border-t border-neutral-800 pt-3 text-[11px] text-neutral-500">
                          <ShieldAlert className="h-4 w-4 shrink-0 text-neutral-500 mt-0.5" />
                          <span>
                            Observed Payment Terms summarize Ghost&apos;s periodic HTTP 402 probes. To enforce
                            challenge-bound <code className="text-neutral-300">ALLOW / HOLD / STOP</code> verdicts
                            before signing USDC, evaluate live responses in your client with{" "}
                            <code className="text-neutral-300">@ghostgate/sdk/guard</code>.
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="border border-amber-900/50 bg-amber-950/15 p-5 space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-xs font-bold uppercase tracking-[0.18em] text-amber-300">
                      UNOBSERVED // NOT IN SIGNED FEED
                    </div>
                    <button
                      type="button"
                      disabled={isLiveProbing}
                      onClick={() => void runLiveProbe(activeQuery)}
                      className="inline-flex items-center justify-center gap-1.5 border border-red-700/80 bg-red-600 px-4 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-white transition hover:bg-red-500 disabled:opacity-50"
                    >
                      <Activity className="h-3.5 w-3.5" />
                      {isLiveProbing ? "PROBING_402..." : "//RUN_LIVE_402_PROBE"}
                    </button>
                  </div>
                  <p className="text-xs text-neutral-400">
                    No monitored Base x402 route matched <code className="text-neutral-200">{activeQuery}</code> in
                    feed sequence #{lookupResult.feedSequence ?? 0}.
                  </p>
                  <p className="text-[11px] text-neutral-500">
                    By default, <code className="text-neutral-300">createGhostGuardedFetch</code> returns{" "}
                    <code className="text-amber-300">HOLD (UNKNOWN_ROUTE)</code> before signing unless you explicitly
                    configure <code className="text-neutral-300">maxUnverifiedAtomic</code>.
                  </p>
                </div>
              )
            ) : (
              <div className="border border-dashed border-neutral-800 p-6 text-center text-xs text-neutral-500">
                Enter any Base x402 endpoint URL, host, or payTo wallet address above—or click a live sample—to inspect observed payment terms.
              </div>
            )}

            {/* Signed Artifact Cryptographic Metadata Bar */}
            {payload && verification ? (
              <div className="grid grid-cols-1 gap-3 border border-neutral-800 bg-neutral-900/20 p-4 text-[11px] md:grid-cols-3">
                <div>
                  <span className="block text-[10px] uppercase tracking-[0.16em] text-neutral-600 font-bold">
                    Feed Issuer (EIP-191)
                  </span>
                  <span className="mt-1 block text-neutral-300 break-all">{payload.issuerAddress}</span>
                  <span className="text-[10px] text-neutral-600">keyId: {payload.keyId}</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase tracking-[0.16em] text-neutral-600 font-bold">
                    Keccak-256 Artifact Hash
                  </span>
                  <span className="mt-1 block text-neutral-300 break-all">
                    {truncateHexAddress(verification.artifactHash)}
                  </span>
                  <span className="text-[10px] text-neutral-600">
                    sig: {truncateHexAddress(verification.signature)}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase tracking-[0.16em] text-neutral-600 font-bold">
                    Snapshot Window
                  </span>
                  <span className="mt-1 block text-neutral-300">
                    Issued: {new Date(payload.issuedAt).toLocaleString()}
                  </span>
                  <span className="text-[10px] text-neutral-600">
                    Expires: {new Date(payload.expiresAt).toLocaleString()}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        {/* ── 2. COPY-PASTE INTEGRATION HUB ── */}
        <section className="border border-neutral-800 bg-neutral-950">
          <div className="flex flex-col gap-4 border-b border-neutral-800 px-6 py-5 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-neutral-100">
              <Terminal className="h-4 w-4 text-red-500" />
              Integration Hub
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIntegrationTab("sdk")}
                className={`border px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] transition ${
                  integrationTab === "sdk"
                    ? "border-red-600 bg-red-600 text-white"
                    : "border-neutral-800 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
                }`}
              >
                @ghostgate/sdk/guard
              </button>
              <button
                type="button"
                onClick={() => setIntegrationTab("mcp")}
                className={`border px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] transition ${
                  integrationTab === "mcp"
                    ? "border-red-600 bg-red-600 text-white"
                    : "border-neutral-800 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
                }`}
              >
                MCP Read-Only
              </button>
              <button
                type="button"
                onClick={() => setIntegrationTab("wire")}
                className={`border px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] transition ${
                  integrationTab === "wire"
                    ? "border-red-600 bg-red-600 text-white"
                    : "border-neutral-800 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
                }`}
              >
                GhostWire (ERC-8183)
              </button>
              <button
                type="button"
                onClick={() => setIntegrationTab("badge")}
                className={`border px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] transition ${
                  integrationTab === "badge"
                    ? "border-red-600 bg-red-600 text-white"
                    : "border-neutral-800 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
                }`}
              >
                Radar Badge (SVG)
              </button>
            </div>
          </div>

          <div className="p-6 space-y-4">
            {integrationTab === "sdk" ? (
              <>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1.5">
                    <p className="text-xs text-neutral-400">
                      Wrap your agent&apos;s HTTP client so live x402 payment challenges are verified against the signed
                      Ghost feed <strong>before</strong> signing USDC authorizations.
                    </p>
                    {recommendedSpendCap.isAutoCalibrated ? (
                      <div className="inline-flex items-center gap-1.5 border border-emerald-900/60 bg-emerald-950/30 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.15em] text-emerald-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        AUTO-CALIBRATED 1.5x SPEND CAP: {recommendedSpendCap.formattedUsdc} ({recommendedSpendCap.literal})
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy("sdk-snippet", sdkSnippet)}
                    className="shrink-0 inline-flex items-center gap-1.5 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600 hover:text-red-400"
                  >
                    {copiedKey === "sdk-snippet" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === "sdk-snippet" ? "COPIED" : "COPY"}
                  </button>
                </div>
                <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/50 p-4 text-xs text-neutral-200">
                  <code>{sdkSnippet}</code>
                </pre>
              </>
            ) : integrationTab === "mcp" ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-neutral-400">
                    Connect LLM agents to Ghost&apos;s zero-DB <code className="text-neutral-200">check_x402_route</code>{" "}
                    and live <code className="text-neutral-200">probe_x402_route</code> MCP tools via{" "}
                    <code className="text-neutral-200">https://www.ghostprotocol.cc/.well-known/mcp.json</code>.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleCopy("mcp-snippet", mcpSnippet)}
                    className="shrink-0 inline-flex items-center gap-1.5 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600 hover:text-red-400"
                  >
                    {copiedKey === "mcp-snippet" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === "mcp-snippet" ? "COPIED" : "COPY"}
                  </button>
                </div>
                <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/50 p-4 text-xs text-neutral-200">
                  <code>{mcpSnippet}</code>
                </pre>
              </>
            ) : integrationTab === "badge" ? (
              <>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-neutral-400">
                    Embed a dynamic zero-DB SVG status badge in your API README or docs reflecting Ghost Radar&apos;s
                    latest Observed Payment Terms for <code className="text-neutral-200">{inspectedSampleUrl}</code>.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopy("badge-markdown", badgeMarkdownSnippet)}
                      className="inline-flex items-center gap-1.5 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600 hover:text-red-400"
                    >
                      {copiedKey === "badge-markdown" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedKey === "badge-markdown" ? "COPIED MARKDOWN" : "COPY MARKDOWN"}
                    </button>
                    <a
                      href={NOMINATE_ROUTE_ISSUE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 border border-red-900/70 bg-red-950/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-red-200 transition hover:border-red-600 hover:bg-red-600 hover:text-white"
                    >
                      NOMINATE ROUTE <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 border border-neutral-800 bg-neutral-900/40 px-4 py-4">
                  <div className="space-y-1.5">
                    <span className="block text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                      Live SVG Badge Preview
                    </span>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={badgePreviewSrc}
                      alt="Ghost Radar x402 Status Badge"
                      className="h-6 w-auto"
                    />
                  </div>
                  <a
                    href={badgePreviewSrc}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
                  >
                    OPEN SVG <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/50 p-4 text-xs text-neutral-200">
                  <code>{badgeMarkdownSnippet}</code>
                </pre>
              </>
            ) : (
              <>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-neutral-400">
                    GhostWire (<code className="text-neutral-200">ERC-8183</code>) remains live on Base Mainnet for
                    direct, opt-in on-chain escrow. Hosted operator admissions are paused by default.
                  </p>
                  <div className="flex items-center gap-2">
                    <a
                      href={`https://basescan.org/address/${GHOSTWIRE_MAINNET_ADDRESS}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600 hover:text-red-400"
                    >
                      BASESCAN <ExternalLink className="h-3 w-3" />
                    </a>
                    <a
                      href={GHOSTWIRE_DOC_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 border border-neutral-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600 hover:text-red-400"
                    >
                      DOCS <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
                <pre className="overflow-x-auto border border-neutral-800 bg-neutral-900/50 p-4 text-xs text-neutral-200">
                  <code>{wireSnippet}</code>
                </pre>
              </>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

export default function InspectorPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-neutral-950 font-mono text-neutral-400">
          <div className="mx-auto max-w-6xl px-4 py-8 md:px-8 space-y-6 animate-pulse">
            <div className="h-12 border-b border-neutral-900 bg-neutral-900/20" />
            <div className="h-64 border border-neutral-900 bg-neutral-900/20" />
          </div>
        </main>
      }
    >
      <RouteInspectorContent />
    </Suspense>
  );
}
