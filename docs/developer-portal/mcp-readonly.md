# Read-Only MCP Server

Ghost Protocol ships a stateless read-only Model Context Protocol (MCP) server (`v0.4.0`) over both **Remote JSON-RPC HTTP** and **Local `stdio` / Docker**.

- **Hosted Endpoint:** `https://www.ghostprotocol.cc/api/mcp/read-only`
- **Discovery Manifests:** `https://www.ghostprotocol.cc/.well-known/mcp.json` · `https://www.ghostprotocol.cc/.well-known/mcp/server-card.json`

## 1. Connect via Remote HTTP (Zero Install)

### Claude Code
```bash
claude mcp add --transport http ghost-protocol https://www.ghostprotocol.cc/api/mcp/read-only
```

### Cursor / VS Code / Windsurf (`mcp.json`)
```json
{
  "mcpServers": {
    "ghost-protocol": {
      "url": "https://www.ghostprotocol.cc/api/mcp/read-only"
    }
  }
}
```

## 2. Connect Locally via Node.js `stdio` or Docker

```bash
# Node.js stdio
node scripts/mcp-server.js

# Docker stdio
docker build -t ghost-protocol-mcp .
docker run -i --rm ghost-protocol-mcp
```

## 3. Available Tools

| Tool | Description |
| :--- | :--- |
| `check_x402_route` | Inspect observed Base Mainnet `x402` USDC pricing, `payTo` wallet continuity, 7-day price drift, and handshake latency from Ghost's pre-signed static feed (zero DB latency). Pass `route` (URL, host, or `0x...` `payTo` address) or omit `route` to list top monitored endpoints. |
| `get_wire_quote` | Request an `ERC-8183` GhostWire escrow fee and execution quote on Base Mainnet (`503` when hosted operator admissions are paused). |
| `get_wire_job_status` | Fetch current status for an existing GhostWire escrow job by `job_id` (`wj_...`). |
