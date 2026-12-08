import { NextRequest, NextResponse } from "next/server";
import { loadStaticRouteFeedArtifact, lookupRoutesInStaticFeed } from "@/lib/x402-route-feed-artifact";

export const runtime = "nodejs";

const SERVER_NAME = "ghost-protocol-readonly-mcp";
const SERVER_VERSION = "0.4.0";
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
    title: "Check x402 Route Radar",
    description:
      "Inspect observed x402 payment terms, payee stability, price drift, and handshake latency on Base Mainnet from Ghost's pre-signed static route feed (zero DB latency).",
    annotations: {
      title: "Check x402 Route Radar",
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
          description:
            "HTTPS x402 endpoint URL, host, or payTo wallet address (0x...). Omit to list top monitored Base Mainnet x402 routes.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 25,
          description: "Maximum number of matching x402 routes to return (1-50).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_wire_quote",
    title: "Get GhostWire Escrow Quote",
    description: "Request a GhostWire ERC-8183 escrow fee and execution quote on Base Mainnet.",
    annotations: {
      title: "Get GhostWire Escrow Quote",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        provider_address: { type: "string", description: "Provider EVM wallet address (0x...)." },
        evaluator_address: { type: "string", description: "Evaluator EVM wallet address (0x...)." },
        principal_amount: {
          type: "string",
          description: "USDC amount in atomic units (6 decimals, e.g. 1000000 for 1 USDC).",
        },
        chain_id: { type: "integer", description: "Target EVM chain ID (8453 for Base Mainnet).", default: 8453 },
        settlement_asset: { type: "string", description: "Settlement token symbol (default USDC).", default: "USDC" },
        client_address: { type: "string", description: "Optional client EVM wallet address (0x...)." },
      },
      required: ["provider_address", "evaluator_address", "principal_amount"],
      additionalProperties: false,
    },
  },
  {
    name: "get_wire_job_status",
    title: "Get GhostWire Job Status",
    description: "Fetch current on-chain and settlement status for an existing GhostWire ERC-8183 escrow job by job_id.",
    annotations: {
      title: "Get GhostWire Job Status",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", description: "GhostWire job identifier (for example: wj_...)." },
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
  context: { baseUrl: string; timeoutMs: number },
): Promise<Record<string, unknown>> => {
  const toolName = normalizeString(params?.name);
  const args =
    params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
      ? (params.arguments as Record<string, unknown>)
      : {};

  if (toolName === "check_x402_route") {
    const loaded = await loadStaticRouteFeedArtifact();
    const routeQuery = normalizeString(args.route);
    const limit = clampInteger(args.limit, 25, 1, 50);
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

  if (toolName === "get_wire_quote") return toolGetWireQuote(args, context);
  if (toolName === "get_wire_job_status") return toolGetWireJobStatus(args, context);

  throw new Error(
    `Unsupported or retired tool '${toolName}'. Active tools: check_x402_route, get_wire_quote, get_wire_job_status.`,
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
  const context = { baseUrl, timeoutMs };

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
