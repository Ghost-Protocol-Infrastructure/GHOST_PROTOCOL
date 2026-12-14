import { formatUsdcAtomic } from "./x402-format";
import type { GhostRouteFeedEntry } from "./x402-route-feed-types";

export const escapeXml = (raw: string): string =>
  raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

type BadgeTone = {
  rightBg: string;
  rightText: string;
  dotFill: string;
  borderColor: string;
};

const TONES: Record<"stable" | "rotated" | "spike" | "unhealthy" | "unobserved", BadgeTone> = {
  stable: {
    rightBg: "#052e16",
    rightText: "#34d399",
    dotFill: "#10b981",
    borderColor: "#14532d",
  },
  rotated: {
    rightBg: "#451a03",
    rightText: "#fbbf24",
    dotFill: "#f59e0b",
    borderColor: "#78350f",
  },
  spike: {
    rightBg: "#450a0a",
    rightText: "#f87171",
    dotFill: "#dc2626",
    borderColor: "#7f1d1d",
  },
  unhealthy: {
    rightBg: "#4c0519",
    rightText: "#fda4af",
    dotFill: "#e11d48",
    borderColor: "#881337",
  },
  unobserved: {
    rightBg: "#171717",
    rightText: "#a3a3a3",
    dotFill: "#525252",
    borderColor: "#262626",
  },
};

export const resolveBadgePresentation = (input: {
  entry: GhostRouteFeedEntry | null;
  feedIsExpired?: boolean;
}): { statusText: string; tone: BadgeTone } => {
  const { entry, feedIsExpired } = input;
  if (!entry) {
    return { statusText: "UNOBSERVED", tone: TONES.unobserved };
  }

  if (entry.healthStatus === "PAYEE_ROTATED" || entry.payToStatus === "ROTATED") {
    return { statusText: "PAYEE ROTATED", tone: TONES.rotated };
  }

  if (entry.healthStatus === "PRICE_SPIKE") {
    return { statusText: "PRICE SPIKE", tone: TONES.spike };
  }

  if (entry.healthStatus === "INVALID_CHALLENGE") {
    return { statusText: "INVALID 402", tone: TONES.unhealthy };
  }

  if (entry.healthStatus === "UNREACHABLE") {
    return { statusText: "UNREACHABLE", tone: TONES.unhealthy };
  }

  const price = formatUsdcAtomic(entry.latestPriceAtomic);
  const priceLabel = price !== "---" ? `${price} · STABLE` : "OBSERVED OK";
  if (feedIsExpired) {
    return {
      statusText: price !== "---" ? `${price} · STALE` : "STALE FEED",
      tone: TONES.rotated,
    };
  }
  return { statusText: priceLabel, tone: TONES.stable };
};

export const renderGhostRadarBadgeSvg = (input: {
  entry: GhostRouteFeedEntry | null;
  feedIsExpired?: boolean;
  label?: string;
}): string => {
  const rawLeft = (input.label?.trim() || "GHOST RADAR").slice(0, 32);
  const { statusText: rawRight, tone } = resolveBadgePresentation({
    entry: input.entry,
    feedIsExpired: input.feedIsExpired,
  });

  const leftText = escapeXml(rawLeft);
  const rightText = escapeXml(rawRight);
  const ariaLabel = escapeXml(`${rawLeft}: ${rawRight}`);

  const charWidth = 6.7;
  const leftWidth = Math.max(88, Math.ceil(rawLeft.length * charWidth + 24));
  const rightWidth = Math.max(86, Math.ceil(rawRight.length * charWidth + 28));
  const totalWidth = leftWidth + rightWidth;
  const height = 24;

  const leftTextX = Math.round(leftWidth / 2) + 2;
  const dotX = leftWidth + 11;
  const rightTextX = leftWidth + 20;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${height}" viewBox="0 0 ${totalWidth} ${height}" role="img" aria-label="${ariaLabel}">`,
    `  <title>${ariaLabel}</title>`,
    `  <rect x="0" y="0" width="${leftWidth}" height="${height}" fill="#0a0a0a"/>`,
    `  <rect x="${leftWidth}" y="0" width="${rightWidth}" height="${height}" fill="${tone.rightBg}"/>`,
    `  <rect x="0" y="0" width="3" height="${height}" fill="#dc2626"/>`,
    `  <rect x="${leftWidth}" y="0" width="1" height="${height}" fill="#262626"/>`,
    `  <rect x="0.5" y="0.5" width="${totalWidth - 1}" height="${height - 1}" fill="none" stroke="${tone.borderColor}" stroke-width="1"/>`,
    `  <circle cx="${dotX}" cy="12" r="3" fill="${tone.dotFill}"/>`,
    `  <g font-family="ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,'Liberation Mono',monospace" font-size="10.5" font-weight="700" letter-spacing="0.6">`,
    `    <text x="${leftTextX}" y="15.5" fill="#e5e5e5" text-anchor="middle">${leftText}</text>`,
    `    <text x="${rightTextX}" y="15.5" fill="${tone.rightText}" text-anchor="start">${rightText}</text>`,
    `  </g>`,
    `</svg>`,
  ].join("\n");
};
