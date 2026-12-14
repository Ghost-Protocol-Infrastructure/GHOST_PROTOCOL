import { NextRequest, NextResponse } from "next/server";
import { canonicalizeX402ResourceUrl } from "@/lib/x402-challenge-parser";
import {
  checkLiveProbeRateLimit,
  executeLiveX402Probe,
  extractLiveProbeClientKey,
} from "@/lib/x402-live-probe";
import { loadStaticRouteFeedArtifact, lookupRoutesInStaticFeed } from "@/lib/x402-route-feed-artifact";

export const runtime = "nodejs";

const SERVER_NAME = "ghost-protocol-readonly-mcp";
const SERVER_VERSION = "0.5.0";
const DEFAULT_TIMEOUT_MS = 15_000;

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown> | null;
};

const TOOL_DEFINITIONS = [
  {
    name: "check_x402_route",
    title: "Check x402 Route Radar Baseline",
    description:
      "Look up historical Observed Payment Terms for Base Mainnet (chainId 8453, USDC exact) x402 endpoints from Ghost Protocol's EIP-191 signed static route feed with zero database queries and zero outbound merchant requests. Use this tool first for fast pre-signing baseline checks, payee continuity history, 7-day price drift, 7-day uptime, or browsing monitored GET/POST x402 routes. Use probe_x402_route instead when you need a real-time live HTTP 402 handshake against the merchant origin or when a route is not yet indexed. Returns feedSequence, feedIssuedAt, feedExpiresAt, feedIsExpired, exactCanonicalUrl, matchCount, and matches/routes entries containing canonicalUrl, method, x402Version, observedTermsLabel, currentPayTo, previousPayTo, payToStatus, payToFirstSeenAt, latestPriceAtomic, median7dPriceAtomic, priceDriftBps, uptime7dPct, totalAttempts7d, healthStatus, and lastValidObservationAt. Reports Observed Payment Terms only and does not guarantee merchant delivery or wallet ownership.",
    annotations: {
      title: "Check x402 Route Radar Baseline",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        route: {
          type: "string",
          maxLength: 512,
          description:
            "Optional HTTPS x402 endpoint URL (exact canonical lookup with query strings/fragments stripped), hostname substring, route title, or payTo EVM wallet address (0x...). Omit to list top monitored Base Mainnet x402 routes ordered by freshness.",
          examples: [
            "https://api.example.com/v1/x402-resource",
            "api.example.com",
            "0x17cd53c04d707ef0dd615ef56c633f02915a7905",
          ],
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          default: 25,
          description:
            "Maximum number of matching or listed x402 route entries to return (integer between 1 and 100; defaults to 25).",
          examples: [10, 25, 50],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "probe_x402_route",
    title: "Probe Live x402 HTTP 402 Handshake",
    description:
      "Execute a stateless, zero-database Live Unauthenticated HTTP 402 Handshake directly against a public HTTPS Base Mainnet x402 endpoint and compare the live challenge terms side-by-side against Ghost's signed static route feed baseline. Use this tool when check_x402_route shows an unindexed or stale route, or when you want to verify live payTo and priceAtomic immediately before signing USDC. Use check_x402_route instead for bulk listing or cached historical baselines without outbound network latency. Enforces strict SSRF defenses (public HTTPS port 443 only; blocks credentials, private/loopback IPv4/IPv6 ranges, DNS rebinding, and 3xx redirects) and rate limits to 20 probes per 60 seconds per IP. If method is omitted and GET returns HTTP 404 or 405, automatically retries once with POST ({}). Returns ok, probeLabel ('Live Unauthenticated HTTP 402 Handshake'), probedAt, canonicalUrl, methodAttempted, retriedWithPost, httpStatus, latencyMs, errorCode, liveOffer (x402Version, payTo, priceAtomic, assetAddress, challengeDigest, description), baseline (feedSequence, indexed, route), and comparison (payToMatchesBaseline, livePriceDriftVsMedianBps, anomalyFlags: PAYEE_MISMATCH_VS_BASELINE, LIVE_PRICE_SPIKE_VS_7D_MEDIAN, ROUTE_IN_PAYEE_COOLDOWN, UNINDEXED_ROUTE). Never signs payments or guarantees merchant delivery or wallet ownership.",
    annotations: {
      title: "Probe Live x402 HTTP 402 Handshake",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          format: "uri",
          pattern: "^https://.+",
          minLength: 10,
          maxLength: 512,
          description:
            "Public HTTPS (port 443) URL of the Base Mainnet x402 endpoint to probe. Query parameters and fragments are stripped during canonicalization so API tokens never leak.",
          examples: [
            "https://api.example.com/v1/x402-resource",
            "https://pro-api.coingecko.com/api/v3/x402/simple/price",
          ],
        },
        method: {
          type: "string",
          enum: ["GET", "POST"],
          description:
            "Optional HTTP method for the unauthenticated 402 challenge probe ('GET' or 'POST'). Omit to try GET first and automatically retry once with POST ('{}') if the origin returns HTTP 404 or 405.",
          examples: ["GET", "POST"],
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "get_wire_quote",
    title: "Get GhostWire ERC-8183 Escrow Quote",
    description:
      "Request a read-only GhostWire ERC-8183 agentic commerce escrow fee and execution reserve quote on Base Mainnet (chainId 8453). Use this tool before creating an ERC-8183 escrow job to preview protocol fees, network gas reserve, and quote TTL. Use get_wire_job_status instead if you already have a job_id, or use check_x402_route / probe_x402_route for x402 HTTP micropayment routes. Note: returns HTTP 503 when hosted GhostWire operator admissions are paused (direct on-chain ERC-8183 calls to 0xCA0c1834c5Ab5cb3778C36649cCBF76879780623 remain available). Returns source, request echo, and quote payload (quoteId, protocolFeeAmount, networkReserveAmount, expiresAt).",
    annotations: {
      title: "Get GhostWire ERC-8183 Escrow Quote",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        provider_address: {
          type: "string",
          pattern: "^0x[a-fA-F0-9]{40}$",
          description: "Provider EVM wallet address (42-character 0x-prefixed hex address) receiving escrow settlement.",
          examples: ["0x17cd53c04d707ef0dd615ef56c633f02915a7905"],
        },
        evaluator_address: {
          type: "string",
          pattern: "^0x[a-fA-F0-9]{40}$",
          description: "Evaluator EVM wallet address (42-character 0x-prefixed hex address) authorized to adjudicate job completion.",
          examples: ["0x64791187b139098ecdb221c189321611730a543f"],
        },
        principal_amount: {
          type: "string",
          pattern: "^[1-9][0-9]*$",
          description:
            "Positive integer USDC principal amount in atomic units (6 decimals; for example, '1000000' equals $1.00 USDC).",
          examples: ["1000000", "5000000"],
        },
        chain_id: {
          type: "integer",
          minimum: 1,
          maximum: 10000000,
          default: 8453,
          description: "Target EVM chain ID (defaults to 8453 for Base Mainnet).",
          examples: [8453],
        },
        settlement_asset: {
          type: "string",
          enum: ["USDC"],
          default: "USDC",
          description: "ERC-20 settlement token symbol (defaults to 'USDC').",
          examples: ["USDC"],
        },
        client_address: {
          type: "string",
          pattern: "^0x[a-fA-F0-9]{40}$",
          description: "Optional client (funder) EVM wallet address (42-character 0x-prefixed hex address).",
          examples: ["0x7284d41b5b852f2bd4c99bdf95043d84452d299c"],
        },
      },
      required: ["provider_address", "evaluator_address", "principal_amount"],
      additionalProperties: false,
    },
  },
  {
    name: "get_wire_job_status",
    title: "Get GhostWire ERC-8183 Job Status",
    description:
      "Fetch current on-chain contract state, settlement disposition, and deliverable artifact validation status for an existing GhostWire ERC-8183 escrow job on Base Mainnet by its job_id. Use this tool to monitor an already-created escrow job through OPEN, FUNDED, SUBMITTED, COMPLETED, REJECTED, or EXPIRED transitions. Use get_wire_quote instead to estimate fees before creating a job, or check_x402_route for x402 HTTP routes. Returns source, jobId, and status payload (publicState, contractState, terminalDisposition, artifactValidationState, and on-chain transaction hashes).",
    annotations: {
      title: "Get GhostWire ERC-8183 Job Status",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          minLength: 3,
          maxLength: 128,
          description: "GhostWire escrow job identifier returned when the job was created (typically prefixed with 'wj_').",
          examples: ["wj_01j9example12345"],
        },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
];

const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
};

const normalizeString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const clampInteger = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
};

const parsePositiveAtomicAmount = (value: unknown): string => {
  const normalized = normalizeString(value);
  if (!/^\d+$/.test(normalized)) return "";
  if (normalized === "0") return "";
  return normalized;
};

const noStoreJson = (body: unknown, status = 200): NextResponse =>
  NextResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
    },
  });

const buildResult = (id: JsonRpcId, result: unknown): Record<string, unknown> => ({
  jsonrpc: "2.0",
  id,
  result,
});

const buildError = (id: JsonRpcId, code: number, message: string, data?: unknown): Record<string, unknown> => ({
  jsonrpc: "2.0",
  id,
  error: {
    code,
    message,
    ...(data !== undefined ? { data } : {}),
  },
});

const toToolResponse = (value: unknown): Record<string, unknown> => ({
  content: [
    {
      type: "text",
      text: JSON.stringify(value, null, 2),
    },
  ],
  structuredContent: value,
});

const resolveBaseUrl = (request: NextRequest): string =>
  (process.env.GHOST_MCP_BASE_URL?.trim() || request.nextUrl.origin).replace(/\/+$/, "");

const fetchJson = async (baseUrl: string, path: string, timeoutMs: number, init?: RequestInit): Promise<unknown> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const method = normalizeString(init?.method || "GET") || "GET";
    const inputHeaders = (init?.headers || {}) as Record<string, string>;
    const headers: Record<string, string> = {
      accept: "application/json",
      "cache-control": "no-store",
      ...inputHeaders,
    };

    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      method,
      headers,
      signal: controller.signal,
    });

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = await response.text();
    }

    if (!response.ok) {
      throw new Error(`Request failed (${response.status}): ${JSON.stringify(payload)}`);
    }

    return payload;
  } finally {
    clearTimeout(timeout);
  }
};

const toolGetWireQuote = async (
  argumentsObject: Record<string, unknown>,
  context: { baseUrl: string; timeoutMs: number },
): Promise<Record<string, unknown>> => {
  const providerAddress = normalizeString(argumentsObject.provider_address);
  const evaluatorAddress = normalizeString(argumentsObject.evaluator_address);
  const principalAmount = parsePositiveAtomicAmount(argumentsObject.principal_amount);
  const chainId = clampInteger(argumentsObject.chain_id, 8453, 1, 10_000_000);
  const settlementAsset = normalizeString(argumentsObject.settlement_asset) || "USDC";
  const clientAddress = normalizeString(argumentsObject.client_address);

  if (!providerAddress || !evaluatorAddress || !principalAmount) {
    throw new Error("provider_address, evaluator_address, and positive principal_amount are required.");
  }

  const payload = await fetchJson(context.baseUrl, "/api/wire/quote", context.timeoutMs, {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      provider: providerAddress,
      evaluator: evaluatorAddress,
      client: clientAddress || undefined,
      principalAmount,
      settlementAsset,
      chainId,
    }),
  });

  return toToolResponse({
    source: `${context.baseUrl}/api/wire/quote`,
    request: {
      providerAddress,
      evaluatorAddress,
      clientAddress: clientAddress || null,
      principalAmount,
      settlementAsset,
      chainId,
    },
    quote: payload,
  });
};

const toolGetWireJobStatus = async (
  argumentsObject: Record<string, unknown>,
  context: { baseUrl: string; timeoutMs: number },
): Promise<Record<string, unknown>> => {
  const jobId = normalizeString(argumentsObject.job_id);
  if (!jobId) {
    throw new Error("job_id is required.");
  }

  const payload = await fetchJson(context.baseUrl, `/api/wire/jobs/${encodeURIComponent(jobId)}`, context.timeoutMs);

  return toToolResponse({
    source: `${context.baseUrl}/api/wire/jobs/${encodeURIComponent(jobId)}`,
    jobId,
    status: payload,
  });
};

const handleToolCall = async (
  params: Record<string, unknown> | null | undefined,
  context: { baseUrl: string; timeoutMs: number; clientKey: string },
): Promise<Record<string, unknown>> => {
  const toolName = normalizeString(params?.name);
  const args =
    params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
      ? (params.arguments as Record<string, unknown>)
      : {};

  if (toolName === "check_x402_route") {
    const loaded = await loadStaticRouteFeedArtifact();
    const routeQuery = normalizeString(args.route);
    const limit = clampInteger(args.limit, 25, 1, 100);
    if (!routeQuery) {
      return toToolResponse({
        feedSequence: loaded.artifact.payload.sequence,
        feedIssuedAt: loaded.artifact.payload.issuedAt,
        feedExpiresAt: loaded.artifact.payload.expiresAt,
        feedIsExpired: loaded.isExpired,
        totalRoutes: loaded.artifact.payload.totalRoutes,
        liveObservedRoutes: loaded.artifact.payload.liveObservedRoutes,
        routes: loaded.artifact.payload.routes.slice(0, limit),
      });
    }
    const found = lookupRoutesInStaticFeed({
      artifact: loaded.artifact,
      byUrl: loaded.byUrl,
      routeOrQuery: routeQuery,
    });
    return toToolResponse({
      feedSequence: loaded.artifact.payload.sequence,
      feedIssuedAt: loaded.artifact.payload.issuedAt,
      feedExpiresAt: loaded.artifact.payload.expiresAt,
      feedIsExpired: loaded.isExpired,
      exactCanonicalUrl: found.exactCanonicalUrl,
      matchCount: found.matches.length,
      matches: found.matches.slice(0, limit),
    });
  }

  if (toolName === "probe_x402_route") {
    const rawUrl = normalizeString(args.url);
    if (!rawUrl) {
      throw new Error("url is required and must be a public HTTPS Base x402 endpoint URL.");
    }
    const canonicalUrl = canonicalizeX402ResourceUrl(rawUrl);
    if (!canonicalUrl) {
      throw new Error(
        "Invalid url: only public HTTPS port-443 URLs without embedded credentials are permitted.",
      );
    }

    const rawMethod = normalizeString(args.method).toUpperCase();
    let method: "GET" | "POST" | undefined;
    if (rawMethod) {
      if (rawMethod !== "GET" && rawMethod !== "POST") {
        throw new Error("Optional method parameter must be 'GET' or 'POST'.");
      }
      method = rawMethod;
    }

    const rateLimit = checkLiveProbeRateLimit(context.clientKey);
    if (!rateLimit.allowed) {
      throw new Error(
        `Live probe rate limit exceeded (${rateLimit.limit} probes per 60s). Retry after ${rateLimit.retryAfterSeconds}s.`,
      );
    }

    const report = await executeLiveX402Probe({
      url: canonicalUrl,
      method,
    });
    return toToolResponse(report);
  }

  if (toolName === "get_wire_quote") return toolGetWireQuote(args, context);
  if (toolName === "get_wire_job_status") return toolGetWireJobStatus(args, context);

  throw new Error(
    `Unsupported or retired tool '${toolName}'. Active tools: check_x402_route, probe_x402_route, get_wire_quote, get_wire_job_status.`,
  );
};

export async function GET(request: NextRequest): Promise<NextResponse> {
  const baseUrl = resolveBaseUrl(request);
  return noStoreJson({
    ok: true,
    apiVersion: 1,
    serverInfo: {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    transport: "jsonrpc-http",
    endpoint: `${request.nextUrl.origin}/api/mcp/read-only`,
    upstreamBaseUrl: baseUrl,
    tools: TOOL_DEFINITIONS,
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let message: JsonRpcRequest;
  try {
    message = (await request.json()) as JsonRpcRequest;
  } catch {
    return noStoreJson(buildError(null, -32700, "Parse error"));
  }

  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return noStoreJson(buildError(null, -32600, "Invalid Request"));
  }

  const id: JsonRpcId = message.id ?? null;
  const method = typeof message.method === "string" ? message.method : "";
  const baseUrl = resolveBaseUrl(request);
  const timeoutMs = parsePositiveInt(process.env.GHOST_MCP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const clientKey = extractLiveProbeClientKey(request.headers);
  const context = { baseUrl, timeoutMs, clientKey };

  if (!method) {
    return noStoreJson(buildError(id, -32600, "Invalid Request: missing method"));
  }

  try {
    if (method === "initialize") {
      const requestedVersion =
        typeof message.params?.protocolVersion === "string" && message.params.protocolVersion.trim()
          ? message.params.protocolVersion.trim()
          : "2024-11-05";
      return noStoreJson(
        buildResult(id, {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        }),
      );
    }

    if (method === "notifications/initialized") {
      return new NextResponse(null, {
        status: 204,
        headers: {
          "cache-control": "no-store",
        },
      });
    }

    if (method === "ping") {
      return noStoreJson(buildResult(id, {}));
    }

    if (method === "tools/list") {
      return noStoreJson(buildResult(id, { tools: TOOL_DEFINITIONS }));
    }

    if (method === "resources/list") {
      return noStoreJson(buildResult(id, { resources: [] }));
    }

    if (method === "resources/templates/list") {
      return noStoreJson(buildResult(id, { resourceTemplates: [] }));
    }

    if (method === "prompts/list") {
      return noStoreJson(buildResult(id, { prompts: [] }));
    }

    if (method === "tools/call") {
      const result = await handleToolCall(message.params as Record<string, unknown> | null | undefined, context);
      return noStoreJson(buildResult(id, result));
    }

    return noStoreJson(buildError(id, -32601, `Method not found: ${method}`));
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "Unknown MCP server error.";
    return noStoreJson(buildError(id, -32000, messageText));
  }
}
