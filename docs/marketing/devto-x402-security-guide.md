---
title: How to Protect x402-fetch AI Agents from Wallet-Swap and Price-Spike Attacks on Base
published: true
description: Stop autonomous AI agents from blind-signing rogue HTTP 402 payment headers on Base Mainnet using a signed pre-flight route radar and 5-line TypeScript guard.
tags: ai, web3, typescript, security
canonical_url: https://ghostprotocol.cc/guides/x402-agent-payment-security
---

HTTP `402 Payment Required` (`x402`) lets autonomous AI agents pay fractions of a cent in Base USDC per API call without human sign-ups or API keys.

There is just one catch: **out of the box, `x402-fetch` bots are gullible.**

When an agent calls a paid URL, the server returns a `402` challenge specifying a `payTo` wallet address and an atomic USDC price. As long as that price sits under your static ceiling, default clients sign an `EIP-3009` (`TransferWithAuthorization`) voucher in milliseconds.

Without historical route telemetry, an unattended agent cannot detect three failure modes:

1. **Silent `payTo` Wallet Swaps:** A compromised API or hijacked domain quietly rotates `payTo` to a drainer wallet.
2. **Dynamic `402` Price Spikes:** An endpoint that normally costs `$0.005 USDC` spikes its header 100x to `$0.50 USDC` during an automated agent loop.
3. **Dead Backends Still Serving `402`:** Across hourly probes of ~50 Base Mainnet `x402` routes on [ghostprotocol.cc/rank](https://ghostprotocol.cc/rank), roughly half of registered endpoints time out or serve malformed challenges at any given hour.

---

## Fix in 5 Lines with `@ghostgate/sdk/guard`

We built an open, zero-custody **Base Mainnet `x402` Route Radar** ([https://ghostprotocol.cc/rank](https://ghostprotocol.cc/rank)) that probes live `402` challenges hourly and publishes an EIP-191 cryptographically signed static feed (`ghost-route-feed/v1`).

Install `@ghostgate/sdk` and wrap `fetch` with `createGhostGuardedFetch` so every `402` challenge is checked against the signed feed in `<2ms` **before** your wallet signs:

```bash
npm install @ghostgate/sdk
```

```ts
import {
  createGhostGuardedFetch,
  GhostGuardBlockedError,
} from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  pinnedIssuerAddress: "0x64791187b139098ecdb221c189321611730a543f",
  mode: "enforce", // or "shadow" to log anomalies without blocking
  maxTotalSpendAtomic: 50_000n, // Hard $0.05 USDC ceiling per call
  failOpenUnderAtomic: 5_000n, // Optional: allow unknown micro-routes <= $0.005
});

try {
  const res = await guardedFetch("https://api.example.com/v1/paid-data");
  console.log(await res.json());
} catch (err) {
  if (err instanceof GhostGuardBlockedError) {
    console.error(
      "Blocked before signing USDC:",
      err.evaluation.decision,
      err.evaluation.reasonCodes,
    );
  }
}
```

---

## Zero-Code Option for Claude Code, Cursor & MCP Agents

If your agent uses MCP, point it at Ghost Protocol's free read-only MCP server (`https://ghostprotocol.cc/.well-known/mcp.json`) so it can call `check_x402_route` before authorizing payments:

```json
{
  "mcpServers": {
    "ghost-x402-radar": {
      "url": "https://ghostprotocol.cc/api/mcp/read-only"
    }
  }
}
```

Explore live observed Base `x402` payment terms or test any URL in the stateless Route Inspector:
- **Live Radar:** [https://ghostprotocol.cc/rank](https://ghostprotocol.cc/rank)
- **Route Inspector:** [https://ghostprotocol.cc/dashboard](https://ghostprotocol.cc/dashboard)
- **Source Code:** [https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL](https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL)
