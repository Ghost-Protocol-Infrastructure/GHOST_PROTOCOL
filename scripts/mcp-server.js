#!/usr/bin/env node

const SERVER_NAME = "ghost-protocol-readonly-mcp";
const SERVER_VERSION = "0.4.0";
const DEFAULT_BASE_URL = "https://ghostprotocol.cc";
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
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${protocol}//${host}${pathname}${parsed.search}`;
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
  const limit = clampInteger(argumentsObject.limit, 25, 1, 50);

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
    const host = String(entry.host || "").toLowerCase();
    const payTo = String(entry.observedPayTo || "").toLowerCase();
    if (
      canonicalUrl.toLowerCase().includes(needle) ||
      host.includes(needle) ||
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
        principal_amount: { type: "string", description: "USDC amount in atomic units (6 decimals, e.g. 1000000 for 1 USDC)." },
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

async function handleToolCall(params) {
  const toolName = normalizeString(params?.name);
  const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};

  if (toolName === "check_x402_route") return toolCheckX402Route(args);
  if (toolName === "get_wire_quote") return toolGetWireQuote(args);
  if (toolName === "get_wire_job_status") return toolGetWireJobStatus(args);
  throw new Error(
    `Unsupported or retired tool '${toolName}'. Active tools: check_x402_route, get_wire_quote, get_wire_job_status.`,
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
