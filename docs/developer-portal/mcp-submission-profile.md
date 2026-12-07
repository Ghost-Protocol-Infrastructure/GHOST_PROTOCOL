# MCP Submission Profile (Copy-Ready)

Use this profile when submitting or refreshing Ghost Protocol across MCP, x402, and AI agent tool directories.

## Canonical identity

- Name: `ghost-protocol-readonly-mcp`
- Category: `Web3 / x402 Payments / Agent Wallet Security`
- Endpoint: `https://ghostprotocol.cc/api/mcp/read-only`
- Manifest: `https://ghostprotocol.cc/.well-known/mcp.json`
- Transport: `jsonrpc-http`

## Short description

Pre-flight safety radar for Base Mainnet x402 payments—inspect observed USDC prices, payee wallet rotations, and endpoint liveness before your AI agent signs a payment.

## Long description

Autonomous AI agents paying HTTP 402 (`x402`) APIs on Base Mainnet sign EIP-3009 USDC authorizations in milliseconds—making them vulnerable to silent `payTo` wallet swaps, sudden 50x–100x price spikes, and dead endpoints that still serve `402` headers.

Ghost Protocol probes Base Mainnet `x402` endpoints hourly and publishes an EIP-191 cryptographically signed route feed (`ghost-route-feed/v1`). This read-only MCP server exposes:

- `check_x402_route`: Zero-latency static lookup of observed HTTP 402 payment terms, payee wallet continuity (`STABLE` vs `ROTATED`), 7-day median USDC price drift, and handshake latency.
- `get_wire_quote` / `get_wire_job_status`: Status helpers for GhostWire (`ERC-8183`) on-chain escrow jobs on Base.

For TypeScript/Node agents, pair with `@ghostgate/sdk/guard` (`createGhostGuardedFetch`) to automatically block unexpected payee rotations and price spikes before signing.

## Tool scope / safety statement

Read-only and zero-custody. This server never holds keys, moves funds, or executes wallet transactions.

## Public artifacts

- Live Radar: `https://ghostprotocol.cc/rank`
- Route Inspector: `https://ghostprotocol.cc/dashboard`
- Signed Route Feed: `https://ghostprotocol.cc/api/trust/feed`
- Stateless Route Lookup: `https://ghostprotocol.cc/api/trust/lookup`
- OpenAPI: `https://ghostprotocol.cc/openapi.json`
- LLM index: `https://ghostprotocol.cc/llms.txt`
- AI plugin manifest: `https://ghostprotocol.cc/.well-known/ai-plugin.json`
- MCP manifest: `https://ghostprotocol.cc/.well-known/mcp.json`
- Terms: `https://ghostprotocol.cc/terms`
- Privacy: `https://ghostprotocol.cc/privacy`

## Support

- Contact: `help@ghostprotocol.cc`
