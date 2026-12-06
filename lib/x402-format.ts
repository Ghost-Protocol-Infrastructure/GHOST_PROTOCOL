import type { RouteHealthStatus } from "@/lib/x402-route-feed-types";

export const formatUsdcAtomic = (rawAtomic: string | null | undefined): string => {
  if (!rawAtomic || !/^\d+$/.test(rawAtomic.trim())) return "---";
  try {
    const atomic = BigInt(rawAtomic.trim());
    const whole = atomic / 1_000_000n;
    const fracRaw = (atomic % 1_000_000n).toString().padStart(6, "0");
    const fracTrimmed = fracRaw.replace(/0+$/, "");
    const fracDisplay = fracTrimmed.length < 2 ? fracRaw.slice(0, 2) : fracTrimmed;
    return `$${whole.toString()}.${fracDisplay} USDC`;
  } catch {
    return "---";
  }
};

export const formatDriftBps = (bps: number | null | undefined): string | null => {
  if (typeof bps !== "number" || !Number.isFinite(bps)) return null;
  if (bps === 0) return "0.0% drift";
  const pct = bps / 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}% vs 7d`;
};

export const formatAgeSeconds = (ageSeconds: number | null | undefined): string => {
  if (typeof ageSeconds !== "number" || !Number.isFinite(ageSeconds)) return "unknown";
  const clamped = Math.max(0, Math.floor(ageSeconds));
  if (clamped < 60) return `${clamped}s ago`;
  if (clamped < 3600) return `${Math.floor(clamped / 60)}m ago`;
  if (clamped < 86400) return `${Math.floor(clamped / 3600)}h ago`;
  return `${Math.floor(clamped / 86400)}d ago`;
};

export const formatRelativeIsoAge = (iso: string | null | undefined): string => {
  if (!iso) return "never";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "unknown";
  return formatAgeSeconds(Math.floor((Date.now() - parsed) / 1000));
};

export const truncateHexAddress = (address: string | null | undefined): string => {
  if (!address) return "---";
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
};

export const getPayToBadgeClassName = (status: "STABLE" | "ROTATED" | "UNOBSERVED"): string => {
  switch (status) {
    case "STABLE":
      return "border-emerald-900/50 bg-emerald-950/20 text-emerald-300";
    case "ROTATED":
      return "border-amber-700/60 bg-amber-950/30 text-amber-300";
    case "UNOBSERVED":
    default:
      return "border-neutral-800 bg-neutral-950 text-neutral-500";
  }
};

export const getHealthBadgeClassName = (status: RouteHealthStatus): string => {
  switch (status) {
    case "OBSERVED_OK":
      return "border-emerald-900/50 bg-emerald-950/20 text-emerald-300";
    case "PAYEE_ROTATED":
      return "border-amber-700/60 bg-amber-950/30 text-amber-300";
    case "PRICE_SPIKE":
      return "border-red-700/70 bg-red-950/30 text-red-300";
    case "UNREACHABLE":
    case "INVALID_CHALLENGE":
    default:
      return "border-rose-900/50 bg-rose-950/20 text-rose-300";
  }
};

export const formatRouteHostPath = (canonicalUrl: string): { host: string; path: string } => {
  try {
    const parsed = new URL(canonicalUrl);
    return {
      host: parsed.host,
      path: `${parsed.pathname}${parsed.search}` || "/",
    };
  } catch {
    return { host: canonicalUrl, path: "" };
  }
};
