# Ghost Protocol

[![Ghost Protocol MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/badges/score.svg)](https://glama.ai/mcp/servers/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/ghost-protocol-infrastructure/ghost_protocol)
[![npm version](https://img.shields.io/npm/v/@ghostgate/sdk.svg)](https://www.npmjs.com/package/@ghostgate/sdk)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Pre-flight `x402` payment safety radar, pre-signing guard SDK, read-only MCP server, and `ERC-8183` escrow infrastructure for autonomous AI agents on **Base Mainnet** (`eip155:8453`).

- **Live Radar:** https://ghostprotocol.cc/rank
- **Route Inspector & Integration Hub:** https://ghostprotocol.cc/dashboard
- **Security Architecture Guide:** https://ghostprotocol.cc/guides/x402-agent-payment-security
- **Trust Artifact Signer (Base):** `0x64791187b139098ecdb221c189321611730a543f`
- **GhostWire Escrow Contract (`ERC-8183`, Base):** `0xCA0c1834c5Ab5cb3778C36649cCBF76879780623`

---

## Core Surfaces

1. **Hourly `x402` Pre-Flight Route Radar (`ghost-route-feed/v1`)**
   - Probes live Base Mainnet `x402` endpoints hourly, stopping at the HTTP `402 Payment Required` handshake to record observed USDC pricing, recipient `payTo` wallet stability, 7-day price drift, and handshake latency into an EIP-712 / cryptographic pre-signed static feed (`GET /api/trust/feed` & `GET /api/trust/lookup`).
2. **Pre-Signing Payment Guard (`@ghostgate/sdk/guard`)**
   - Drop-in `fetch` wrapper (`createGhostGuardedFetch`) that intercepts HTTP `402` challenges *before* an autonomous agent signs an EIP-3009 `TransferWithAuthorization`, blocking silent `payTo` wallet hijacks, sudden price spikes, and dead endpoints.
3. **Read-Only MCP Server (Remote HTTP & Local `stdio` / Docker)**
   - Exposes `check_x402_route`, `get_wire_quote`, and `get_wire_job_status` over both stateless JSON-RPC HTTP (`https://ghostprotocol.cc/api/mcp/read-only`) and local `stdio` (`node scripts/mcp-server.js` or `Dockerfile`).
4. **GhostWire Escrow (`ERC-8183`)**
   - Non-custodial milestone and deliverable escrow contract on Base Mainnet for larger agent-to-agent jobs where upfront `x402` payment is unsuitable.

---

## Quick Start: Pre-Signing `x402` Guard (`@ghostgate/sdk`)

```bash
npm install @ghostgate/sdk viem
```

```ts
import { createGhostGuardedFetch, GhostPreflightBlockedError } from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  maxAtomicAmount: 50_000n, // hard cap: $0.05 USDC (6 decimals)
  blockOnPayToChange: true,
  maxPriceMultiplier: 2.0,
});

try {
  const res = await guardedFetch("https://api.example.com/paid-endpoint");
  console.log(await res.json());
} catch (err) {
  if (err instanceof GhostPreflightBlockedError) {
    console.error("Blocked unsafe x402 payment:", err.evaluation.reasons);
  }
}
```

---

## Quick Start: Connect via MCP

### Option A — Remote Hosted MCP Endpoint (Zero Install)

**Claude Code:**
```bash
claude mcp add --transport http ghost-protocol https://ghostprotocol.cc/api/mcp/read-only
```

**`mcp.json` (Cursor / VS Code / Windsurf):**
```json
{
  "mcpServers": {
    "ghost-protocol": {
      "url": "https://ghostprotocol.cc/api/mcp/read-only"
    }
  }
}
```

### Option B — Local `stdio` or Docker Container

```bash
# Node.js stdio
node scripts/mcp-server.js

# Docker stdio
docker build -t ghost-protocol-mcp .
docker run -i --rm ghost-protocol-mcp
```

### Exposed Read-Only MCP Tools
- `check_x402_route` — Inspect observed `x402` USDC pricing, `payTo` wallet stability, 7-day price drift, and latency from Ghost's pre-signed static route feed.
- `get_wire_quote` — Request an `ERC-8183` GhostWire escrow fee and execution quote on Base Mainnet.
- `get_wire_job_status` — Inspect current status for an existing GhostWire escrow job (`wj_...`).

---

## Developer Documentation

- Developer Portal: [`docs/developer-portal/README.md`](docs/developer-portal/README.md)
- Platform How-To: [`docs/platform-how-to.md`](docs/platform-how-to.md)
- Node Quickstart: [`docs/developer-portal/quickstart-node.md`](docs/developer-portal/quickstart-node.md)
- Python Quickstart: [`docs/developer-portal/quickstart-python.md`](docs/developer-portal/quickstart-python.md)
- Onboarding & Configuration: [`docs/developer-portal/onboarding-and-configuration.md`](docs/developer-portal/onboarding-and-configuration.md)
- Machine Manifests: [`public/llms.txt`](public/llms.txt) · [`public/.well-known/mcp.json`](public/.well-known/mcp.json) · [`public/openapi.json`](public/openapi.json)

## Local Development

```bash
npm install
npm run dev                  # Start Next.js app locally
npm run mcp:readonly         # Run stdio MCP server locally
npm run verify:mcp:readonly  # Verify live zero-DB feed & MCP JSON-RPC contract
npm run typecheck            # Run TypeScript check
```
