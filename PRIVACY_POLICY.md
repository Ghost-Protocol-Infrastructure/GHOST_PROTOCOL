# GHOST PROTOCOL PRIVACY POLICY

**Last Updated:** December 8, 2026

This Privacy Policy explains how **Ghost Protocol Infrastructure LLC** ("Ghost Protocol," "we," "us," or "our") collects, uses, and discloses information when you access `www.ghostprotocol.cc`, query Ghost Radar (`GET /api/trust/feed`, `GET /api/trust/lookup`), connect via our Read-Only MCP Server (`/api/mcp/read-only`), integrate `@ghostgate/sdk`, or interact with `GhostWire` (`ERC-8183`) on Base Mainnet (collectively, the "Platform").

---

## 1. PUBLIC BLOCKCHAIN & PUBLIC ENDPOINT TELEMETRY

- **Public Blockchain Data:** Transactions on Base Mainnet (including `x402` USDC settlements and `GhostWire` `ERC-8183` escrow states) are permanently recorded on a public ledger outside our control and cannot be altered or deleted by us.
- **Public HTTP `402` Route Probes:** Ghost Radar periodically probes publicly advertised Base Mainnet `x402` HTTP endpoints (stopping at the `402 Payment Required` challenge header without submitting user data) to publish observed USDC pricing, public `payTo` wallet addresses, and handshake latency in our signed static feed (`ghost-route-feed/v1`).

---

## 2. INFORMATION WE COLLECT

We design the Platform for zero-custody, minimal-data operation:

1. **Standard Edge & API Request Metadata:** When you or your agent fetch `/radar`, `/inspector`, `/api/trust/*`, or `/api/mcp/read-only`, our hosting infrastructure (Vercel and GitHub raw CDN) processes standard HTTP metadata (IP address, user-agent, request path, and timestamp) for delivery, caching, rate-limiting, and abuse prevention.
2. **Optional Paid Pre-Flight & GhostWire Records:** When `POST /api/trust/preflight` or `GhostWire` job status APIs are used, we record public EVM wallet addresses, cryptographic payment nonces/hashes, and on-chain job identifiers strictly for replay protection and state verification.
3. **Direct Communications:** If you email us at `help@ghostprotocol.cc`, we receive your email address and message contents in order to respond.

---

## 3. ZERO AI PAYLOAD SURVEILLANCE

Ghost Protocol **never** proxies, intercepts, reads, logs, or stores the prompts, completions, files, or business payloads sent between your AI agents and third-party `x402` services. `@ghostgate/sdk/guard` evaluates `402` payment challenges locally inside your own runtime before your wallet signs.

---

## 4. HOW WE USE & SHARE INFORMATION

We do **not** sell, rent, or trade personal data, nor do we run behavioral ad trackers. Information is processed solely to:
- Serve and verify signed `x402` route feeds, MCP tool responses, and `GhostWire` escrow status;
- Prevent replay attacks, DDoS abuse, and quota exhaustion;
- Operate through core infrastructure providers (Vercel, Neon Postgres, GitHub, Cloudflare DNS) and comply with applicable law or lawful subpoenas.

---

## 5. YOUR PRIVACY RIGHTS (GDPR, UK GDPR & CCPA)

Depending on your jurisdiction, you may request access to, correction of, or deletion of off-chain personal data under our control by emailing **help@ghostprotocol.cc**. Note that public blockchain records on Base Mainnet cannot be modified or erased by any party.

---

## 6. CONTACT

**Ghost Protocol Infrastructure LLC**
Email: **help@ghostprotocol.cc**
