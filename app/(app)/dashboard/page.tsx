"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Check,
  Copy,
  ExternalLink,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Vault,
} from "lucide-react";
import { formatEther } from "viem";
import {
  useAccount,
  useChainId,
  useReadContract,
  useSwitchChain,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";
import TerminalHeader from "@/components/TerminalHeader";
import { GHOST_VAULT_ABI, GHOST_VAULT_ADDRESS } from "@/lib/constants";
import type {
  GhostRouteFeedArtifact,
  GhostRouteFeedEntry,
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

type IntegrationTab = "sdk" | "mcp" | "wire";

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

const BASE_MAINNET_CHAIN_ID = 8453;
const GHOSTWIRE_MAINNET_ADDRESS = "0xCA0c1834c5Ab5cb3778C36649cCBF76879780623";
const GHOSTWIRE_DOC_URL =
  "https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/blob/main/docs/developer-portal/ghostwire.md";
const VAULT_BASESCAN_WRITE_URL = `https://basescan.org/address/${GHOST_VAULT_ADDRESS}#writeContract`;
const VAULT_BASESCAN_READ_URL = `https://basescan.org/address/${GHOST_VAULT_ADDRESS}#readContract`;

function DashboardInspectorContent() {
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

  // ── Integration Hub & Copy Feedback ────────────────────────────────────────
  const [integrationTab, setIntegrationTab] = useState<IntegrationTab>("sdk");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // ── Neon-Independent Legacy GhostVault On-Chain Recovery (wagmi) ───────────
  const { address: connectedAddress, isConnected } = useAccount();
  const chainId = useChainId();
  const isBaseMainnet = chainId === BASE_MAINNET_CHAIN_ID;
  const { switchChain, isPending: isSwitchingChain, error: switchChainError } = useSwitchChain();

  const {
    data: rawMerchantBalance,
    isLoading: isReadingVault,
    isError: isVaultReadError,
    refetch: refetchVaultBalance,
  } = useReadContract({
    address: GHOST_VAULT_ADDRESS,
    abi: GHOST_VAULT_ABI,
    functionName: "merchantBalances",
    args: connectedAddress ? [connectedAddress] : undefined,
    chainId: BASE_MAINNET_CHAIN_ID,
    query: {
      enabled: Boolean(isConnected && connectedAddress && isBaseMainnet),
    },
  });

  const {
    writeContract,
    data: withdrawTxHash,
    isPending: isSendingWithdraw,
    error: withdrawWriteError,
  } = useWriteContract();

  const {
    isLoading: isConfirmingWithdraw,
    isSuccess: isWithdrawConfirmed,
  } = useWaitForTransactionReceipt({
    hash: withdrawTxHash,
    chainId: BASE_MAINNET_CHAIN_ID,
  });

  useEffect(() => {
    if (isWithdrawConfirmed) {
      void refetchVaultBalance();
    }
  }, [isWithdrawConfirmed, refetchVaultBalance]);

  const merchantBalanceWei = typeof rawMerchantBalance === "bigint" ? rawMerchantBalance : 0n;
  const hasWithdrawableBalance = merchantBalanceWei > 0n;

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

  const handleSelectExampleRoute = (canonicalUrl: string) => {
    setQueryInput(canonicalUrl);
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
    lookupResult?.matches?.[0]?.canonicalUrl ||
    exampleLiveRoutes[0]?.canonicalUrl ||
    "https://api.example.com/v1/x402-resource";

  const sdkSnippet = `import { createGhostGuardedFetch, GhostGuardBlockedError } from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  walletClient, // viem WalletClient on Base Mainnet (8453)
  feedUrl: "https://ghostprotocol.cc/api/trust/feed",
  mode: "enforce", // or "shadow" for dry-run telemetry
  maxTotalSpendAtomic: 50_000n, // $0.05 USDC per-call hard cap
});

try {
  const response = await guardedFetch("${inspectedSampleUrl}");
  const data = await response.json();
} catch (error) {
  if (error instanceof GhostGuardBlockedError) {
    console.error("Blocked before signing:", error.verdict.decision, error.verdict.reasonCodes);
  }
}`;

  const mcpSnippet = `// 1. Discovery manifest (add to your MCP client)
// https://ghostprotocol.cc/.well-known/mcp.json

// 2. Zero-DB x402 route inspection call (POST https://ghostprotocol.cc/api/mcp/read-only)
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
}`;

  const wireSnippet = `// GhostWire (ERC-8183 AgenticCommerce) on Base Mainnet (Chain ID 8453)
// Contract: ${GHOSTWIRE_MAINNET_ADDRESS}
// Hosted operator admissions are paused by default; use direct on-chain ERC-8183 calls
// for opt-in client-funded escrow and merchant deliverables.
// Reference: ${GHOSTWIRE_DOC_URL}`;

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
                href="/rank"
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
                  placeholder="https://... or search by host, payTo address, or agentId"
                  className="w-full border border-neutral-800 bg-neutral-950 pl-10 pr-4 py-3 text-xs text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-red-600 transition-colors"
                />
              </div>
              <button
                type="submit"
                disabled={isLookingUp}
                className="px-6 py-3 bg-neutral-100 text-neutral-950 text-xs font-bold uppercase tracking-[0.18em] transition hover:bg-red-600 hover:text-white disabled:opacity-50"
              >
                {isLookingUp ? "INSPECTING..." : "//INSPECT_ROUTE"}
              </button>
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

                          {entry.agentId ? (
                            <Link
                              href={`/agent/${encodeURIComponent(entry.agentId)}`}
                              className="shrink-0 inline-flex items-center border border-red-900/50 bg-red-950/20 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-red-300 transition hover:border-red-600 hover:text-white"
                            >
                              ERC-8004 AGENT #{entry.agentId}
                            </Link>
                          ) : null}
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
                <div className="border border-amber-900/50 bg-amber-950/15 p-5 space-y-2">
                  <div className="text-xs font-bold uppercase tracking-[0.18em] text-amber-300">
                    UNOBSERVED // NOT IN SIGNED FEED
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
                Enter any Base x402 endpoint URL, host, payTo address, or ERC-8004 agent ID above—or click a live sample—to inspect observed payment terms.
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
            </div>
          </div>

          <div className="p-6 space-y-4">
            {integrationTab === "sdk" ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-neutral-400">
                    Wrap your agent&apos;s HTTP client so live x402 payment challenges are verified against the signed
                    Ghost feed <strong>before</strong> signing USDC authorizations.
                  </p>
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
                    MCP tool via <code className="text-neutral-200">https://ghostprotocol.cc/.well-known/mcp.json</code>.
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

        {/* ── 3. NEON-INDEPENDENT LEGACY GHOSTVAULT RECOVERY CARD ── */}
        <section className="border border-neutral-800 bg-neutral-950">
          <div className="flex flex-col gap-3 border-b border-neutral-800 px-6 py-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-neutral-200">
              <Vault className="h-4 w-4 text-neutral-500" />
              Legacy GhostVault On-Chain Recovery
            </div>
            <div className="flex items-center gap-3 text-[10px] uppercase tracking-[0.16em]">
              <a
                href={VAULT_BASESCAN_READ_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-neutral-500 transition hover:text-red-500"
              >
                READ_CONTRACT <ExternalLink className="h-3 w-3" />
              </a>
              <a
                href={VAULT_BASESCAN_WRITE_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-neutral-400 transition hover:text-red-500"
              >
                DIRECT_BASESCAN_WITHDRAW <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="p-6 space-y-4 text-xs">
            <p className="text-neutral-500 leading-relaxed">
              Legacy GhostGate Express endpoints are retired (<code className="text-neutral-300">410 Gone</code>).
              Historical <code className="text-neutral-300">depositCredit()</code> calls purchased non-refundable
              credits; only allocated <code className="text-neutral-300">merchantBalances[wallet]</code> on{" "}
              <code className="text-neutral-300">{GHOST_VAULT_ADDRESS}</code> (Base Mainnet) are withdrawable via{" "}
              <code className="text-neutral-300">withdraw()</code>. This check queries Base Mainnet directly via RPC
              with zero database dependency.
            </p>

            {!isConnected || !connectedAddress ? (
              <div className="flex flex-col gap-3 border border-neutral-800 bg-neutral-900/30 p-4 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-neutral-400">
                  Connect a wallet in the top-right header to check <code className="text-neutral-200">merchantBalances</code>{" "}
                  on Base Mainnet, or call <code className="text-neutral-200">withdraw()</code> directly on Basescan.
                </span>
                <a
                  href={VAULT_BASESCAN_WRITE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 inline-flex items-center gap-1.5 border border-neutral-700 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-neutral-200 transition hover:border-red-600 hover:text-red-400"
                >
                  BASESCAN #WRITECONTRACT <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            ) : !isBaseMainnet ? (
              <div className="flex flex-col gap-3 border border-amber-900/50 bg-amber-950/15 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="font-bold uppercase tracking-wider text-amber-300">
                    WRONG NETWORK (CHAIN ID {chainId})
                  </p>
                  <p className="text-neutral-400">
                    Switch your wallet to Base Mainnet (8453) to query and withdraw legacy{" "}
                    <code className="text-neutral-200">GhostVault</code> merchant balances.
                  </p>
                  {switchChainError ? (
                    <p className="text-[11px] text-red-400">{switchChainError.message}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={isSwitchingChain}
                  onClick={() => switchChain({ chainId: BASE_MAINNET_CHAIN_ID })}
                  className="shrink-0 border border-amber-500 bg-amber-500/10 px-4 py-2 text-[10px] font-bold uppercase tracking-widest text-amber-200 transition hover:bg-amber-500 hover:text-neutral-950 disabled:opacity-50"
                >
                  {isSwitchingChain ? "SWITCHING..." : "SWITCH_TO_BASE_MAINNET"}
                </button>
              </div>
            ) : isVaultReadError ? (
              <div className="flex flex-col gap-3 border border-red-900/50 bg-red-950/15 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="font-bold uppercase tracking-wider text-red-300">
                    UNABLE TO READ ON-CHAIN BALANCE VIA RPC
                  </p>
                  <p className="text-neutral-400">
                    RPC read failed for <code className="text-neutral-200">{truncateHexAddress(connectedAddress)}</code>.
                    Retry below or inspect/withdraw directly on Basescan.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void refetchVaultBalance()}
                    className="border border-neutral-700 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-neutral-200 transition hover:border-red-600"
                  >
                    RETRY_RPC
                  </button>
                  <a
                    href={VAULT_BASESCAN_WRITE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="border border-neutral-700 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-neutral-300 transition hover:border-red-600"
                  >
                    BASESCAN
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4 border border-neutral-800 bg-neutral-900/30 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-neutral-500 font-bold">
                    Connected Wallet ({truncateHexAddress(connectedAddress)}) · Base Mainnet
                  </p>
                  <p className="text-lg font-bold text-neutral-100">
                    {isReadingVault ? "READING ON-CHAIN..." : `${formatEther(merchantBalanceWei)} ETH`}
                  </p>
                  <p className="text-[11px] text-neutral-500">
                    {hasWithdrawableBalance
                      ? "Withdrawable allocated merchant balance detected on GhostVault."
                      : "0.0000 ETH allocated in GhostVault.merchantBalances for this address."}
                  </p>
                  {withdrawWriteError ? (
                    <p className="text-[11px] text-red-400">{withdrawWriteError.message}</p>
                  ) : null}
                  {withdrawTxHash ? (
                    <p className="text-[11px] text-emerald-300">
                      {isConfirmingWithdraw
                        ? "Confirming withdrawal on Base..."
                        : isWithdrawConfirmed
                          ? "Withdrawal confirmed on Base: "
                          : "Submitted: "}
                      <a
                        href={`https://basescan.org/tx/${withdrawTxHash}`}
                        target="_blank"
                        rel="noreferrer"
                        className="underline hover:text-white"
                      >
                        {truncateHexAddress(withdrawTxHash)}
                      </a>
                    </p>
                  ) : null}
                </div>

                <button
                  type="button"
                  disabled={!hasWithdrawableBalance || isSendingWithdraw || isConfirmingWithdraw || isReadingVault}
                  onClick={() =>
                    writeContract({
                      address: GHOST_VAULT_ADDRESS,
                      abi: GHOST_VAULT_ABI,
                      functionName: "withdraw",
                      chainId: BASE_MAINNET_CHAIN_ID,
                    })
                  }
                  className="shrink-0 border border-neutral-700 bg-neutral-100 px-4 py-2.5 text-[10px] font-bold uppercase tracking-widest text-neutral-950 transition hover:border-red-600 hover:bg-red-600 hover:text-white disabled:cursor-not-allowed disabled:border-neutral-800 disabled:bg-neutral-950 disabled:text-neutral-600"
                >
                  {isSendingWithdraw || isConfirmingWithdraw
                    ? "WITHDRAWING..."
                    : hasWithdrawableBalance
                      ? "WITHDRAW_ONCHAIN_BALANCE"
                      : "NO_WITHDRAWABLE_BALANCE"}
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

export default function DashboardPage() {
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
      <DashboardInspectorContent />
    </Suspense>
  );
}
