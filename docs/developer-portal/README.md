# Ghost Protocol Developer Documentation

Ghost Protocol provides zero-custody pre-flight payment safety infrastructure for autonomous AI agents operating on **Base Mainnet (`eip155:8453`)**.

## Product Pillars

1. **Ghost Radar (`/radar`)**
   - Hourly automated prober that inspects live Base Mainnet `x402` endpoints (`HTTP 402 Payment Required`), recording **Observed Payment Terms** (USDC atomic amount, `payTo` wallet continuity, 7-day price drift, and handshake latency) into an EIP-191 cryptographically signed static feed (`ghost-route-feed/v1`).
2. **Ghost Guard (`/inspector` & `@ghostgate/sdk/guard`)**
   - Drop-in TypeScript `fetch` wrapper (`createGhostGuardedFetch`) that verifies live `402` payment challenges against the signed route feed in `<2ms` **before** an agent's wallet signs an `EIP-3009` USDC transfer authorization.
3. **Read-Only MCP Server (`/api/mcp/read-only` & `stdio`)**
   - Zero-install HTTP JSON-RPC and local `stdio`/Docker Model Context Protocol server exposing `check_x402_route`, `get_wire_quote`, and `get_wire_job_status`.
4. **GhostWire (`ERC-8183`)**
   - Immutable on-chain `AgenticCommerce` escrow contract on Base Mainnet (`0xCA0c1834c5Ab5cb3778C36649cCBF76879780623`) for higher-value deliverable jobs.

## Documentation Index

- **[Architecture](./architecture.md)** — End-to-end flow of the hourly prober, EIP-191 signed static feed, zero-DB edge serving, and client pre-signing evaluation.
- **[SDK Reference (`@ghostgate/sdk/guard`)](./sdk-reference.md)** — `createGhostGuardedFetch`, policy options, reason codes, and cryptographic feed verification.
- **[HTTP API Reference](./api-reference.md)** — `GET /api/trust/feed`, `GET /api/trust/lookup`, `POST /api/trust/preflight`, and `GET /api/wire/jobs/{jobId}`.
- **[Read-Only MCP Server](./mcp-readonly.md)** — Connecting Claude Code, Cursor, Windsurf, or Docker `stdio` clients to `check_x402_route`.
- **[GhostWire (`ERC-8183`) Escrow](./ghostwire.md)** — Direct Base Mainnet escrow contract workflow and [Webhook Reference](./ghostwire-webhooks.md).
