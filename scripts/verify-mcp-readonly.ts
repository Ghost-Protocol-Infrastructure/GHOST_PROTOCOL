type RpcResponse = {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
};

const DEFAULT_BASE_URL = "https://www.ghostprotocol.cc";
const DEFAULT_SERVICE_SLUG = "agent-18755";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_COUNT = 3;
const DEFAULT_RETRY_DELAY_MS = 1_000;

const baseUrl = (process.env.BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
const serviceSlug = (process.env.MCP_TEST_SERVICE_SLUG || DEFAULT_SERVICE_SLUG).trim();
const includeDbTools = process.env.MCP_VERIFY_INCLUDE_DB_TOOLS === "true";

const parsePositiveInteger = (raw: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(raw || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const timeoutMs = parsePositiveInteger(process.env.MCP_VERIFY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
const retryCount = parsePositiveInteger(process.env.MCP_VERIFY_RETRY_COUNT, DEFAULT_RETRY_COUNT);
const retryDelayMs = parsePositiveInteger(process.env.MCP_VERIFY_RETRY_DELAY_MS, DEFAULT_RETRY_DELAY_MS);

const assert = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

const normalizeString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const isTransientFetchError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return [
    "fetch failed",
    "socket close",
    "unexpected socket close",
    "ecconnreset",
    "econnreset",
    "und_err_socket",
    "aborterror",
    "etimedout",
    "timed out",
    "socket hang up",
  ].some((fragment) => message.toLowerCase().includes(fragment));
};

const isRetryableStatus = (status: number): boolean =>
  [408, 425, 429, 500, 502, 503, 504, 520, 522, 524].includes(status);

const timedFetch = async (
  input: string,
  init?: RequestInit,
): Promise<{ response: Response; elapsedMs: number; attempts: number }> => {
  let lastError: unknown;

  for (let attempt = 1; attempt <= retryCount; attempt += 1) {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();

    try {
      const response = await fetch(input, {
        ...init,
        signal: controller.signal,
      });
      const elapsedMs = Date.now() - startedAt;

      if (attempt < retryCount && isRetryableStatus(response.status)) {
        console.warn(
          `[warn] fetch ${init?.method || "GET"} ${input} returned HTTP ${response.status} on attempt ${attempt}/${retryCount}; retrying`,
        );
        await sleep(retryDelayMs * attempt);
        continue;
      }

      return {
        response,
        elapsedMs,
        attempts: attempt,
      };
    } catch (error) {
      lastError = error;
      if (attempt < retryCount && isTransientFetchError(error)) {
        console.warn(
          `[warn] fetch ${init?.method || "GET"} ${input} failed on attempt ${attempt}/${retryCount}: ${error instanceof Error ? error.message : String(error)}`,
        );
        await sleep(retryDelayMs * attempt);
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`Fetch failed for ${input}`);
};

const expectJson = async <T>(response: Response, context: string): Promise<T> => {
  try {
    return (await response.json()) as T;
  } catch {
    throw new Error(`${context}: expected JSON response but received non-JSON payload`);
  }
};

const equivalentGhostHosts = (url: string): string[] => {
  const normalized = url.replace(/\/+$/, "");
  if (normalized.startsWith("https://www.ghostprotocol.cc")) {
    return [normalized, normalized.replace("https://www.ghostprotocol.cc", "https://ghostprotocol.cc")];
  }
  if (normalized.startsWith("https://ghostprotocol.cc")) {
    return [normalized, normalized.replace("https://ghostprotocol.cc", "https://www.ghostprotocol.cc")];
  }
  return [normalized];
};

const rpcCall = async (id: number, method: string, params?: Record<string, unknown>): Promise<RpcResponse> => {
  const { response, elapsedMs, attempts } = await timedFetch(`${baseUrl}/api/mcp/read-only`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "cache-control": "no-store",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? {},
    }),
  });

  assert(response.status === 200, `MCP RPC ${method} failed with HTTP ${response.status}`);
  const payload = await expectJson<RpcResponse>(response, `MCP RPC ${method}`);
  assert(!payload.error, `MCP RPC ${method} returned error: ${JSON.stringify(payload.error)}`);
  console.log(`[ok] rpc ${method} (${elapsedMs}ms, attempt ${attempts}/${retryCount})`);
  return payload;
};

const run = async (): Promise<void> => {
  console.log(`Verifying MCP & static route feed endpoints at ${baseUrl} (includeDbTools=${includeDbTools})`);

  // 1. Verify zero-DB signed route feed endpoint
  const feedResult = await timedFetch(`${baseUrl}/api/trust/feed`, {
    method: "GET",
    headers: {
      accept: "application/json",
      "cache-control": "no-store",
    },
  });
  assert(feedResult.response.status === 200, `GET /api/trust/feed returned HTTP ${feedResult.response.status}`);
  const feedBody = await expectJson<{
    ok?: boolean;
    artifact?: { payload?: { schemaVersion?: string; routes?: unknown[] } };
  }>(feedResult.response, "GET /api/trust/feed");
  assert(feedBody.ok === true, "GET /api/trust/feed missing ok=true");
  assert(
    feedBody.artifact?.payload?.schemaVersion === "ghost-route-feed/v1",
    "GET /api/trust/feed returned unexpected schemaVersion",
  );
  assert(Array.isArray(feedBody.artifact?.payload?.routes), "GET /api/trust/feed missing routes array");
  console.log(`[ok] trust feed (${feedResult.elapsedMs}ms, attempt ${feedResult.attempts}/${retryCount})`);

  // 2. Verify MCP endpoint metadata
  const metadataResult = await timedFetch(`${baseUrl}/api/mcp/read-only`, {
    method: "GET",
    headers: {
      accept: "application/json",
      "cache-control": "no-store",
    },
  });
  assert(metadataResult.response.status === 200, `GET /api/mcp/read-only returned HTTP ${metadataResult.response.status}`);
  const metadata = await expectJson<{
    ok?: boolean;
    endpoint?: string;
    tools?: Array<{ name?: string }>;
    transport?: string;
  }>(metadataResult.response, "GET /api/mcp/read-only");
  assert(metadata.ok === true, "MCP metadata payload missing ok=true");
  assert(metadata.transport === "jsonrpc-http", "MCP metadata transport must be jsonrpc-http");
  assert(Array.isArray(metadata.tools), "MCP metadata missing tools array");
  const metadataToolNames = new Set((metadata.tools ?? []).map((tool) => tool?.name).filter(Boolean));
  assert(metadataToolNames.has("check_x402_route"), "MCP metadata missing check_x402_route tool");
  assert(metadataToolNames.has("list_agents"), "MCP metadata missing list_agents tool");
  assert(metadataToolNames.has("get_agent_details"), "MCP metadata missing get_agent_details tool");
  console.log(`[ok] metadata (${metadataResult.elapsedMs}ms, attempt ${metadataResult.attempts}/${retryCount})`);

  // 3. Verify /.well-known/mcp.json manifest
  const manifestResult = await timedFetch(`${baseUrl}/.well-known/mcp.json`, {
    method: "GET",
    headers: {
      accept: "application/json",
      "cache-control": "no-store",
    },
  });
  assert(manifestResult.response.status === 200, `GET /.well-known/mcp.json returned HTTP ${manifestResult.response.status}`);
  const manifest = await expectJson<{
    transport?: { url?: string };
    tools?: Array<{ name?: string }>;
  }>(manifestResult.response, "GET /.well-known/mcp.json");
  const expectedUrl = `${baseUrl}/api/mcp/read-only`;
  const manifestUrl = normalizeString(manifest.transport?.url).replace(/\/+$/, "");
  const acceptableTransportUrls = new Set(equivalentGhostHosts(expectedUrl));
  assert(
    acceptableTransportUrls.has(manifestUrl),
    `MCP manifest transport URL mismatch: expected one of ${Array.from(acceptableTransportUrls).join(", ")}`,
  );
  const manifestToolNames = new Set((manifest.tools ?? []).map((tool) => tool?.name).filter(Boolean));
  assert(manifestToolNames.has("check_x402_route"), "MCP manifest missing check_x402_route tool");
  console.log(`[ok] manifest (${manifestResult.elapsedMs}ms, attempt ${manifestResult.attempts}/${retryCount})`);

  // 4. Verify MCP JSON-RPC initialize & tools/list
  const initializeResponse = await rpcCall(1, "initialize", { protocolVersion: "2024-11-05" });
  const initializeResult = (initializeResponse.result || {}) as {
    serverInfo?: { name?: string; version?: string };
  };
  assert(initializeResult.serverInfo?.name === "ghost-protocol-readonly-mcp", "initialize returned unexpected server name");

  const toolsListResponse = await rpcCall(2, "tools/list");
  const toolsListResult = (toolsListResponse.result || {}) as {
    tools?: Array<{ name?: string }>;
  };
  const toolsListNames = new Set((toolsListResult.tools ?? []).map((tool) => tool?.name).filter(Boolean));
  assert(toolsListNames.has("check_x402_route"), "tools/list missing check_x402_route");

  // 5. Verify zero-DB check_x402_route tool (list + targeted query)
  const checkListResponse = await rpcCall(3, "tools/call", {
    name: "check_x402_route",
    arguments: {
      limit: 5,
    },
  });
  const checkListResult = (checkListResponse.result || {}) as {
    structuredContent?: { feedSequence?: number; routes?: Array<{ canonicalUrl?: string }> };
  };
  assert(
    typeof checkListResult.structuredContent?.feedSequence === "number",
    "check_x402_route list response missing feedSequence",
  );
  assert(
    Array.isArray(checkListResult.structuredContent?.routes),
    "check_x402_route list response missing routes array",
  );

  const sampleRoute = checkListResult.structuredContent?.routes?.[0]?.canonicalUrl ?? "https://example.com/x402";
  const checkLookupResponse = await rpcCall(4, "tools/call", {
    name: "check_x402_route",
    arguments: {
      route: sampleRoute,
      limit: 5,
    },
  });
  const checkLookupResult = (checkLookupResponse.result || {}) as {
    structuredContent?: { matchCount?: number; matches?: unknown[] };
  };
  assert(
    Array.isArray(checkLookupResult.structuredContent?.matches),
    "check_x402_route lookup response missing matches array",
  );

  // 6. Optional Neon-backed DB checks (disabled by default so daily cron causes zero Neon wakeups)
  if (includeDbTools) {
    const listAgentsResponse = await rpcCall(5, "tools/call", {
      name: "list_agents",
      arguments: {
        limit: 1,
        page: 1,
      },
    });
    const listAgentsResult = (listAgentsResponse.result || {}) as { structuredContent?: { agents?: unknown[] } };
    assert(Array.isArray(listAgentsResult.structuredContent?.agents), "list_agents response missing agents array");

    await rpcCall(6, "tools/call", {
      name: "get_payment_requirements",
      arguments: {
        service_slug: serviceSlug,
      },
    });
  }

  console.log("MCP zero-DB verification completed successfully.");
};

void run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`MCP verification failed: ${message}`);
  process.exit(1);
});
