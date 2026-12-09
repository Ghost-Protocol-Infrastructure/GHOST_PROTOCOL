# Ghost Protocol Architecture

Ghost Protocol separates **hourly route observation** from **zero-DB edge reads** and **client-side pre-signing enforcement** so autonomous agents get `<2ms` pre-flight checks with zero custody risk.

## 1. Hourly `x402` Route Sampler (`ghost-hourly-batch.yml`)

- Runs once per hour on GitHub Actions (`scripts/run-hourly-batch.ts` -> `lib/x402-route-sampler.ts`).
- Discovers and probes Base Mainnet `x402` endpoints using SSRF-safe HTTP requests (`lib/ssrf-safe-fetch.ts`), stopping at the `402 Payment Required` challenge header without paying.
- Records observed USDC atomic prices, recipient `payTo` wallet rotations (with cooldown tracking), 7-day rolling median price drift (in basis points), and handshake latency in Postgres (`MonitoredX402Route` & `MonitoredX402RouteObservation`).
- Canonicalizes and signs the `ghost-route-feed/v1` snapshot using EIP-191 (`0x64791187b139098ecdb221c189321611730a543f`) with monotonic anti-rollback `sequence` numbers and publishes the static JSON artifact to the `feed-snapshots` branch.

## 2. Stateless Zero-DB Serving (`www.ghostprotocol.cc`)

- `GET /api/trust/feed`, `GET /api/trust/lookup`, `POST /api/mcp/read-only` (`check_x402_route`), `/radar`, and `/inspector` read directly from the signed static feed artifact (`lib/x402-route-feed-artifact.ts`) with in-memory caching—**zero database queries on public traffic**.
- Labels all feed metrics strictly as **Observed Payment Terms**, reflecting what an endpoint advertised during periodic probes rather than a guarantee of future delivery.

## 3. Pre-Signing Guard (`@ghostgate/sdk/guard`)

- `createGhostGuardedFetch` intercepts HTTP `402` challenges inside the buyer's runtime *before* signing an `EIP-3009` authorization.
- Verifies the feed's EIP-191 signature against `pinnedIssuerAddress`, checks freshness and anti-rollback sequence numbers, compares the live `402` `payTo` and `maxAmountRequired` against observed route history and buyer caps, and emits `ALLOW`, `HOLD`, or `STOP`.

## 4. Direct Escrow Rail (`GhostWire` `ERC-8183`)

- For multi-step or higher-value work unsuitable for instant `x402` micropayments, `GhostWire` (`0xCA0c1834c5Ab5cb3778C36649cCBF76879780623` on Base Mainnet) provides non-custodial on-chain USDC escrow with explicit client, provider, and evaluator roles.
