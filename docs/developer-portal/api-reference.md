# HTTP API Reference

Base URL: `https://www.ghostprotocol.cc`

---

## 1. `GET /api/trust/feed`

Returns the latest EIP-191 signed Base Mainnet `x402` route feed (`ghost-route-feed/v1`) with freshness metadata. Zero database queries.

**Response (`200 OK`):**
```json
{
  "ok": true,
  "source": "remote_static",
  "isExpired": false,
  "ageSeconds": 412,
  "artifact": {
    "payload": {
      "schemaVersion": "ghost-route-feed/v1",
      "sequence": 9,
      "issuedAt": "2026-12-09T01:18:34.772Z",
      "expiresAt": "2026-12-09T03:18:34.772Z",
      "issuerAddress": "0x64791187b139098ecdb221c189321611730a543f",
      "totalRoutes": 47,
      "liveObservedRoutes": 21,
      "routes": []
    },
    "verification": {
      "algorithm": "eip191-personal-sign",
      "artifactHash": "0x...",
      "signature": "0x..."
    }
  }
}
```

---

## 2. `GET /api/trust/lookup?route=<query>`

Stateless URL, host, or `payTo` wallet lookup against the signed route feed.

- **Query params:** `route` (or alias `q`) — HTTPS URL, hostname, or `0x...` `payTo` wallet address; optional `limit` (`1..50`).
- **Response (`200 OK`):** `{ ok, feedSequence, feedIssuedAt, feedExpiresAt, feedIsExpired, feedAgeSeconds, exactCanonicalUrl, matchCount, matches }`.

---

## 3. `POST /api/mcp/read-only` (and `GET /api/mcp/read-only`)

Stateless JSON-RPC 2.0 Model Context Protocol endpoint exposing `check_x402_route`, `get_wire_quote`, and `get_wire_job_status`. See [mcp-readonly.md](./mcp-readonly.md).

---

## 4. `POST /api/trust/preflight` (Challenge-Bound Verdict — Gated)

Evaluates a live `x402` challenge payload (`resource`, `chainId`, `assetAddress`, `payTo`, `amountAtomic`, optional `buyerCapAtomic`) and returns an EIP-191 signed `ghost-preflight-verdict/v1` (`ALLOW` / `HOLD` / `STOP`).
- Returns `503 PAID_PREFLIGHT_DISABLED` while operating in Free Radar Mode (`GHOST_PAID_PREFLIGHT_ENABLED` unset/`false`).
- When enabled on commercial infrastructure, issues a `$0.01 USDC` (`10000` atomic) Base Mainnet `x402` challenge payable to `0x6D1F2814fC91971dB8b58A124eBfeB8bC7504c6f`.

---

## 5. `GET /api/wire/jobs/{jobId}`

Reads current on-chain and deliverable status for an existing `GhostWire` (`ERC-8183`) escrow job.

---

## Retired Endpoints (`410 Gone`)

Legacy ERC-8004 directory (`/api/agents*`, `/api/agent-offerings*`, `/api/agent-gateway/*`, `/api/telemetry/*`) and GhostGate Express (`/api/gate/*`, `/api/pricing`, `/api/sync-credits`, `/api/fulfillment/ticket`) permanently return `410 Gone`.
