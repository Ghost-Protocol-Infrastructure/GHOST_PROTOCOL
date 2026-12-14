#!/usr/bin/env node

const SERVER_NAME = "ghost-protocol-readonly-mcp";
const SERVER_VERSION = "0.5.0";
const DEFAULT_BASE_URL = "https://www.ghostprotocol.cc";
const DEFAULT_STATIC_FEED_URL =
  "https://raw.githubusercontent.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/feed-snapshots/ghost-route-feed-v1.json";
const DEFAULT_TIMEOUT_MS = 15_000;
const FEED_CACHE_TTL_MS = 60_000;

const baseUrl = (process.env.GHOST_MCP_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
const staticFeedUrl = (process.env.GHOST_STATIC_FEED_URL || DEFAULT_STATIC_FEED_URL).trim();
const timeoutMs = parsePositiveInt(process.env.GHOST_MCP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);

let buffer = Buffer.alloc(0);
let useContentLengthFraming = false;
let cachedFeed = null;
let cachedFeedFetchedAtMs = 0;

function parsePositiveInt(raw, fallback) {
  if (!raw) return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function writeMessage(message) {
  const json = JSON.stringify(message);
  if (useContentLengthFraming) {
    const payload = Buffer.from(json, "utf8");
    const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "utf8");
    process.stdout.write(Buffer.concat([header, payload]));
    return;
  }
  process.stdout.write(`${json}\n`);
}

function writeResult(id, result) {
  writeMessage({
    jsonrpc: "2.0",
    id,
    result,
  });
}

function writeError(id, code, message, data) {
  writeMessage({
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  });
}

function parseHeaders(rawHeaders) {
  const headers = new Map();
  const lines = rawHeaders.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;
    const separatorIndex = line.indexOf(":");
    if (separatorIndex <= 0) continue;
    const key = line.slice(0, separatorIndex).trim().toLowerCase();
    const value = line.slice(separatorIndex + 1).trim();
    headers.set(key, value);
  }
  return headers;
}

function parseIncomingBuffer() {
  while (buffer.length > 0) {
    // Skip leading whitespace/empty lines between frames
    let leadingOffset = 0;
    while (
      leadingOffset < buffer.length &&
      (buffer[leadingOffset] === 0x0a ||
        buffer[leadingOffset] === 0x0d ||
        buffer[leadingOffset] === 0x20 ||
        buffer[leadingOffset] === 0x09)
    ) {
      leadingOffset += 1;
    }
    if (leadingOffset > 0) {
      buffer = buffer.slice(leadingOffset);
    }
    if (buffer.length === 0) return;

    // Auto-detect legacy Content-Length framing vs MCP standard newline-delimited JSON-RPC
    const prefix = buffer.slice(0, Math.min(buffer.length, 32)).toString("utf8");
    if (/^content-length:/i.test(prefix)) {
      const crlfSeparator = buffer.indexOf("\r\n\r\n");
      const lfSeparator = buffer.indexOf("\n\n");
      let separatorIndex = -1;
      let separatorLen = 4;
      if (crlfSeparator >= 0 && (lfSeparator < 0 || crlfSeparator < lfSeparator)) {
        separatorIndex = crlfSeparator;
        separatorLen = 4;
      } else if (lfSeparator >= 0) {
        separatorIndex = lfSeparator;
        separatorLen = 2;
      }
      if (separatorIndex < 0) return;

      const rawHeaders = buffer.slice(0, separatorIndex).toString("utf8");
      const headers = parseHeaders(rawHeaders);
      const contentLength = Number.parseInt(headers.get("content-length") || "", 10);
      if (!Number.isFinite(contentLength) || contentLength < 0) {
        buffer = Buffer.alloc(0);
        return;
      }

      const messageStart = separatorIndex + separatorLen;
      const messageEnd = messageStart + contentLength;
      if (buffer.length < messageEnd) return;

      useContentLengthFraming = true;
      const messageBody = buffer.slice(messageStart, messageEnd).toString("utf8");
      buffer = buffer.slice(messageEnd);
      dispatchRawJson(messageBody);
      continue;
    }

    // Standard MCP stdio transport: newline-delimited JSON-RPC
    const newlineIndex = buffer.indexOf(0x0a);
    if (newlineIndex < 0) return;

    useContentLengthFraming = false;
    const line = buffer.slice(0, newlineIndex).toString("utf8").trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!line) continue;
    dispatchRawJson(line);
  }
}

function dispatchRawJson(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        void handleMessage(item);
      }
      return;
    }
    void handleMessage(parsed);
  } catch {
    writeError(null, -32700, "Parse error");
  }
}

function toToolResponse(value) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(value, null, 2),
      },
    ],
    structuredContent: value,
  };
}

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function parsePositiveAtomicAmount(value) {
  const normalized = normalizeString(value);
  if (!/^\d+$/.test(normalized)) return "";
  if (normalized === "0") return "";
  return normalized;
}

async function fetchJsonUrl(url, init = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const method = normalizeString(init.method || "GET") || "GET";
    const inputHeaders = init.headers && typeof init.headers === "object" ? init.headers : {};
    const headers = {
      accept: "application/json",
      "cache-control": "no-store",
      ...inputHeaders,
    };

    const response = await fetch(url, {
      ...init,
      method,
      headers,
      signal: controller.signal,
    });

    let payload = null;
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
}

async function loadStaticFeed() {
  const now = Date.now();
  if (cachedFeed && now - cachedFeedFetchedAtMs < FEED_CACHE_TTL_MS) {
    return cachedFeed;
  }

  let artifact = await fetchJsonUrl(staticFeedUrl);
  if (artifact && artifact.artifact && artifact.artifact.payload) {
    artifact = artifact.artifact;
  }
  if (!artifact || !artifact.payload || !Array.isArray(artifact.payload.routes)) {
    // Fallback to hosted zero-DB endpoint
    const fallback = await fetchJsonUrl(`${baseUrl}/api/trust/feed`);
    artifact = fallback && fallback.artifact ? fallback.artifact : fallback;
  }
  if (!artifact || !artifact.payload || !Array.isArray(artifact.payload.routes)) {
    throw new Error("Unable to load Ghost signed route feed artifact.");
  }

  cachedFeed = artifact;
  cachedFeedFetchedAtMs = now;
  return artifact;
}

function canonicalizeLookupUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return raw.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.replace(/\/{2,}/g, "/") || "/";
    return `https://${host}${pathname}`;
  } catch {
    return raw.toLowerCase();
  }
}

async function toolCheckX402Route(argumentsObject = {}) {
  const artifact = await loadStaticFeed();
  const payload = artifact.payload;
  const routes = Array.isArray(payload.routes) ? payload.routes : [];
  const expiresAtMs = Date.parse(payload.expiresAt || "");
  const isExpired = Number.isFinite(expiresAtMs) ? Date.now() > expiresAtMs : false;

  const routeQuery = normalizeString(argumentsObject.route);
  const limit = clampInteger(argumentsObject.limit, 25, 1, 100);

  if (!routeQuery) {
    return toToolResponse({
      feedSequence: payload.sequence ?? null,
      feedIssuedAt: payload.issuedAt ?? null,
      feedExpiresAt: payload.expiresAt ?? null,
      feedIsExpired: isExpired,
      totalRoutes: payload.totalRoutes ?? routes.length,
      liveObservedRoutes: payload.liveObservedRoutes ?? null,
      routes: routes.slice(0, limit),
    });
  }

  const normalizedTarget = canonicalizeLookupUrl(routeQuery);
  const needle = routeQuery.toLowerCase();
  let exactCanonicalUrl = null;
  const matches = [];

  for (const entry of routes) {
    const canonicalUrl = String(entry.canonicalUrl || "");
    if (canonicalUrl.toLowerCase() === normalizedTarget) {
      exactCanonicalUrl = canonicalUrl;
      matches.unshift(entry);
      continue;
    }
    const title = String(entry.title || "").toLowerCase();
    const payTo = String(entry.currentPayTo || entry.observedPayTo || "").toLowerCase();
    if (
      canonicalUrl.toLowerCase().includes(needle) ||
      title.includes(needle) ||
      (payTo && payTo === needle)
    ) {
      matches.push(entry);
    }
  }

  return toToolResponse({
    feedSequence: payload.sequence ?? null,
    feedIssuedAt: payload.issuedAt ?? null,
    feedExpiresAt: payload.expiresAt ?? null,
    feedIsExpired: isExpired,
    exactCanonicalUrl,
    matchCount: matches.length,
    matches: matches.slice(0, limit),
  });
}

async function toolProbeX402Route(argumentsObject = {}) {
  const url = normalizeString(argumentsObject.url);
  if (!url) {
    throw new Error("url is required and must be a public HTTPS Base x402 endpoint URL.");
  }
  const method = normalizeString(argumentsObject.method).toUpperCase();
  if (method && method !== "GET" && method !== "POST") {
    throw new Error("Optional method parameter must be 'GET' or 'POST'.");
  }

  const qs = new URLSearchParams({ url });
  if (method) qs.set("method", method);
  const report = await fetchJsonUrl(`${baseUrl}/api/trust/probe?${qs.toString()}`);
  return toToolResponse(report);
}

async function toolGetWireQuote(argumentsObject = {}) {
  const providerAddress = normalizeString(argumentsObject.provider_address);
  const evaluatorAddress = normalizeString(argumentsObject.evaluator_address);
  const principalAmount = parsePositiveAtomicAmount(argumentsObject.principal_amount);
  const chainId = clampInteger(argumentsObject.chain_id, 8453, 1, 10_000_000);
  const settlementAsset = normalizeString(argumentsObject.settlement_asset) || "USDC";
  const clientAddress = normalizeString(argumentsObject.client_address);

  if (!providerAddress || !evaluatorAddress || !principalAmount) {
    throw new Error("provider_address, evaluator_address, and positive principal_amount are required.");
  }

  const payload = await fetchJsonUrl(`${baseUrl}/api/wire/quote`, {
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
    source: `${baseUrl}/api/wire/quote`,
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
}

async function toolGetWireJobStatus(argumentsObject = {}) {
  const jobId = normalizeString(argumentsObject.job_id);
  if (!jobId) {
    throw new Error("job_id is required.");
  }

  const encodedJobId = encodeURIComponent(jobId);
  const payload = await fetchJsonUrl(`${baseUrl}/api/wire/jobs/${encodedJobId}`);

  return toToolResponse({
    source: `${baseUrl}/api/wire/jobs/${encodedJobId}`,
    jobId,
    status: payload,
  });
}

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

async function handleToolCall(params) {
  const toolName = normalizeString(params?.name);
  const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};

  if (toolName === "check_x402_route") return toolCheckX402Route(args);
  if (toolName === "probe_x402_route") return toolProbeX402Route(args);
  if (toolName === "get_wire_quote") return toolGetWireQuote(args);
  if (toolName === "get_wire_job_status") return toolGetWireJobStatus(args);
  throw new Error(
    `Unsupported or retired tool '${toolName}'. Active tools: check_x402_route, probe_x402_route, get_wire_quote, get_wire_job_status.`,
  );
}

async function handleMessage(message) {
  if (!message || typeof message !== "object") return;
  const { id, method, params } = message;
  if (!method || typeof method !== "string") {
    if (id !== undefined) {
      writeError(id ?? null, -32600, "Invalid Request: missing method");
    }
    return;
  }

  // Notifications have no `id` and must not emit a response
  if (id === undefined) {
    return;
  }

  try {
    if (method === "initialize") {
      const requestedVersion =
        typeof params?.protocolVersion === "string" && params.protocolVersion.trim()
          ? params.protocolVersion.trim()
          : "2024-11-05";
      writeResult(id, {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION,
        },
      });
      return;
    }

    if (method === "ping") {
      writeResult(id, {});
      return;
    }

    if (method === "tools/list") {
      writeResult(id, {
        tools: TOOL_DEFINITIONS,
      });
      return;
    }

    if (method === "resources/list") {
      writeResult(id, {
        resources: [],
      });
      return;
    }

    if (method === "resources/templates/list") {
      writeResult(id, {
        resourceTemplates: [],
      });
      return;
    }

    if (method === "prompts/list") {
      writeResult(id, {
        prompts: [],
      });
      return;
    }

    if (method === "tools/call") {
      const result = await handleToolCall(params || {});
      writeResult(id, result);
      return;
    }

    writeError(id, -32601, `Method not found: ${method}`);
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "Unknown MCP server error.";
    writeError(id, -32000, messageText);
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
  parseIncomingBuffer();
});

process.stdin.on("error", () => {
  process.exitCode = 1;
});
