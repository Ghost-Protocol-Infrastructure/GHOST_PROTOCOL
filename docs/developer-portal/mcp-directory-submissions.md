# MCP Directory Submissions

This page tracks Ghost Protocol MCP listing readiness for agent/tool directories.

## Submission packet (canonical)

Use these URLs in every directory submission:

- MCP endpoint: `https://ghostprotocol.cc/api/mcp/read-only`
- MCP metadata: `https://ghostprotocol.cc/api/mcp/read-only` (`GET`)
- MCP manifest: `https://ghostprotocol.cc/.well-known/mcp.json`
- Signed x402 Route Feed: `https://ghostprotocol.cc/api/trust/feed`
- Stateless x402 Lookup: `https://ghostprotocol.cc/api/trust/lookup`
- OpenAPI: `https://ghostprotocol.cc/openapi.json`
- LLM index: `https://ghostprotocol.cc/llms.txt`
- AI plugin manifest: `https://ghostprotocol.cc/.well-known/ai-plugin.json`
- Terms: `https://ghostprotocol.cc/terms`
- Privacy: `https://ghostprotocol.cc/privacy`

Tool list:

- `check_x402_route`
- `get_wire_quote`
- `get_wire_job_status`

Scope statement:

- "Zero-custody MCP server for Base Mainnet x402 pre-flight payment route inspection (`check_x402_route`) and ERC-8183 GhostWire escrow status. Checks observed 402 prices, payee wallet rotations, and handshake latency before an AI agent signs USDC authorizations."

## Directory targets

Status meanings:
- `READY`: packet complete and endpoint live.
- `SUBMIT`: requires manual external listing submission.
- `LISTED`: public listing confirmed.

| Directory | Status | Notes |
|---|---|---|
| Smithery | LISTED (refresh description) | https://smithery.ai/servers/ghostprotocol/readonly-mcp |
| MCP.so | SUBMIT | Requires signed-in web submission (auth-gated). |
| mcpservers.org | SUBMIT | Pending / refresh with x402 pre-flight profile. |
| PulseMCP / Glama.ai | SUBMIT | Submit `https://ghostprotocol.cc/.well-known/mcp.json`. |
| Awesome-x402 / Coinbase x402 Ecosystem | PR | Submit `@ghostgate/sdk/guard` + `ghostprotocol.cc` under Client Security / Tooling. |

Copy-ready listing profile:

- `docs/developer-portal/mcp-submission-profile.md`

## Verification checklist before each submission

1. `GET /api/mcp/read-only` returns `ok: true` and `check_x402_route`.
2. `POST /api/mcp/read-only` with `tools/list` returns 200 and tool schema.
3. `/.well-known/mcp.json` resolves and matches live endpoint URL.
4. `GET /api/trust/feed`, `openapi.json`, and `llms.txt` are reachable from production.
