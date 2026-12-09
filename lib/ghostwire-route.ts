import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";

export const GHOSTWIRE_JSON_BODY_MAX_BYTES = 32 * 1024;

export const parsePositiveIntBounded = (input: {
  value: string | null;
  fallback: number;
  max: number;
}): number => {
  const raw = input.value?.trim();
  if (!raw) return input.fallback;
  if (!/^\d+$/.test(raw)) return input.fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return input.fallback;
  return Math.min(parsed, input.max);
};

export const parseJsonBodyWithLimit = async (
  request: NextRequest,
  options?: {
    maxBytes?: number;
    invalidJsonErrorCode?: string;
    payloadTooLargeErrorCode?: string;
  },
): Promise<
  | { ok: true; body: unknown }
  | {
      ok: false;
      status: 400 | 413;
      error: string;
      errorCode: string;
    }
> => {
  const maxBytes = Math.max(1_024, options?.maxBytes ?? GHOSTWIRE_JSON_BODY_MAX_BYTES);
  const contentLengthRaw = request.headers.get("content-length")?.trim();
  if (contentLengthRaw && /^\d+$/.test(contentLengthRaw)) {
    const contentLength = Number.parseInt(contentLengthRaw, 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: "Request body too large.",
        errorCode: options?.payloadTooLargeErrorCode ?? "PAYLOAD_TOO_LARGE",
      };
    }
  }

  let rawBody = "";
  try {
    rawBody = await request.text();
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Invalid JSON body.",
      errorCode: options?.invalidJsonErrorCode ?? "INVALID_JSON_BODY",
    };
  }

  if (Buffer.byteLength(rawBody, "utf8") > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: "Request body too large.",
      errorCode: options?.payloadTooLargeErrorCode ?? "PAYLOAD_TOO_LARGE",
    };
  }

  try {
    return { ok: true, body: JSON.parse(rawBody) };
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Invalid JSON body.",
      errorCode: options?.invalidJsonErrorCode ?? "INVALID_JSON_BODY",
    };
  }
};

export const ghostWireJson = (body: unknown, status = 200): NextResponse =>
  NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });

export const parseGhostWireJsonBody = async (request: NextRequest) =>
  parseJsonBodyWithLimit(request, {
    maxBytes: GHOSTWIRE_JSON_BODY_MAX_BYTES,
    invalidJsonErrorCode: "INVALID_WIRE_JSON_BODY",
    payloadTooLargeErrorCode: "WIRE_PAYLOAD_TOO_LARGE",
  });

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const parseRequiredString = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const parseOptionalString = (value: unknown): string | null => {
  if (value == null) return null;
  return parseRequiredString(value);
};

export const parseHttpUrlString = (value: unknown): string | null => {
  const parsed = parseOptionalString(value);
  if (!parsed) return null;

  try {
    const url = new URL(parsed);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
};

export const parseAtomicAmountString = (value: unknown): bigint | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = BigInt(trimmed);
  return parsed > 0n ? parsed : null;
};

export const parseHex32String = (value: unknown): `0x${string}` | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return /^0x[a-f0-9]{64}$/.test(trimmed) ? (trimmed as `0x${string}`) : null;
};

export const parseHashString = (value: unknown): `0x${string}` | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return /^0x[a-f0-9]{64}$/.test(trimmed) ? (trimmed as `0x${string}`) : null;
};

export const parseWireApprovalMode = (value: unknown): "exact" | "unlimited" | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized === "exact" || normalized === "unlimited" ? normalized : null;
};

export const parseAddressString = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    return getAddress(value.trim()).toLowerCase();
  } catch {
    return null;
  }
};
