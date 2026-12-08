# @ghostgate/sdk

Pre-flight `x402` payment guard, EIP-191 signed Base Mainnet route feed verifier, and `ERC-8183` (`GhostWire`) direct escrow SDK for autonomous AI agents.

- **Live Base `x402` Route Radar:** [https://ghostprotocol.cc/rank](https://ghostprotocol.cc/rank)
- **Pre-Flight Route Inspector:** [https://ghostprotocol.cc/dashboard](https://ghostprotocol.cc/dashboard)
- **Security Guide:** [https://ghostprotocol.cc/guides/x402-agent-payment-security](https://ghostprotocol.cc/guides/x402-agent-payment-security)

---

## Why `@ghostgate/sdk/guard`?

Standard `x402-fetch` clients automatically sign EIP-3009 Base USDC authorizations for whatever `payTo` wallet and atomic amount an HTTP `402 Payment Required` header demands (up to a static ceiling). That leaves autonomous agent wallets exposed to three failure modes:

1. **Silent `payTo` Wallet Swaps:** An endpoint rotates its recipient address to an unverified or attacker wallet (`PAYEE_ROTATED` / `PAYEE_MISMATCH`).
2. **Dynamic `402` Price Spikes:** An endpoint that normally charges `$0.005 USDC` suddenly demands `$0.50 USDC` (`PRICE_SPIKE` / `PRICE_ABOVE_OBSERVED_BASELINE`).
3. **Dead Backends Serving `402`:** Unhealthy endpoints (`BACKEND_UNHEALTHY`) or mid-retry offer mutations (`GhostGuardOfferMutatedError`).

`createGhostGuardedFetch` intercepts every `402` challenge **before** your wallet signs, verifies Ghost Protocol's EIP-191 signed static Base route feed (`ghost-route-feed/v1`, `<2ms` warm-cache evaluation, anti-rollback sequence checks), and blocks anomalous offers prior to signing.

---

## Install

```bash
npm install @ghostgate/sdk
```

---

## Quickstart: Pre-Signing `x402` Guard (`@ghostgate/sdk/guard`)

```ts
import {
  createGhostGuardedFetch,
  GhostGuardBlockedError,
} from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  pinnedIssuerAddress: "0x64791187b139098ecdb221c189321611730a543f",
  mode: "enforce", // or "shadow" to log decisions without blocking
  maxTotalSpendAtomic: 50_000n, // Hard $0.05 USDC ceiling per request
  failOpenUnderAtomic: 5_000n, // Optional: allow unknown micro-routes <= $0.005 USDC
  onDecision: (evaluation) => {
    console.log(evaluation.decision, evaluation.reasonCodes, evaluation.offer);
  },
});

try {
  const response = await guardedFetch("https://api.example.com/v1/paid-endpoint");
  const data = await response.json();
  console.log(data);
} catch (error) {
  if (error instanceof GhostGuardBlockedError) {
    console.error(
      "Blocked before signing USDC:",
      error.evaluation.decision,
      error.evaluation.reasonCodes,
    );
  }
}
```

### Guard Options (`GhostGuardOptions`)

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `privateKey` | `` `0x${string}` `` | — | Base wallet private key (provide `privateKey` or `signer`). |
| `signer` | `Signer` | — | Pre-built `x402` signer instance. |
| `mode` | `"enforce" \| "shadow"` | `"enforce"` | `"enforce"` throws `GhostGuardBlockedError` before signing unless decision is `"ALLOW"`; `"shadow"` logs via `onDecision` without blocking. |
| `pinnedIssuerAddress` | `string` | — | Optional pinned EIP-191 feed signer (`0x64791187b139098ecdb221c189321611730a543f`). |
| `maxTotalSpendAtomic` | `bigint \| string \| number` | — | Maximum Base USDC atomic amount (`6` decimals; `10_000n` = `$0.01`). |
| `failOpenUnderAtomic` | `bigint \| string \| number` | — | Optional micro-spend threshold allowing unknown/stale routes when no hard anomaly (`PAYEE_ROTATED`, `PRICE_SPIKE`, `BACKEND_UNHEALTHY`) is present. |
| `ghostBaseUrl` | `string` | `"https://ghostprotocol.cc"` | Base URL serving `/api/trust/feed`. |
| `feedRefreshTtlMs` | `number` | `60000` | Warm-memory cache TTL for the signed route feed. |

### Offline Feed Verification Helpers

You can also verify and evaluate signed `ghost-route-feed/v1` artifacts directly:

```ts
import {
  verifyGhostRouteFeedArtifact,
  evaluateOfferWithVerifiedFeed,
} from "@ghostgate/sdk/guard";

const feedRes = await fetch("https://ghostprotocol.cc/api/trust/feed");
const { artifact } = await feedRes.json();

const isValid = await verifyGhostRouteFeedArtifact({
  artifact,
  pinnedIssuerAddress: "0x64791187b139098ecdb221c189321611730a543f",
});
```

---

## Read-Only MCP Server (Zero-Code Agent Integration)

For Claude Code, Cursor, OpenClaw, and MCP-compatible agents, connect Ghost's zero-latency `check_x402_route` tool:

- **MCP Manifest:** `https://ghostprotocol.cc/.well-known/mcp.json`
- **JSON-RPC Endpoint:** `https://ghostprotocol.cc/api/mcp/read-only`

---

## Direct `x402` Helper (`GhostAgent.requestX402`)

```ts
import { GhostAgent } from "@ghostgate/sdk";

const agent = new GhostAgent({
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  chainId: 8453,
});

const result = await agent.requestX402({
  url: "https://merchant.example.com/ask",
  method: "POST",
  body: { prompt: "hello" },
  maxAmountAtomic: "50000",
});
```

---

## GhostWire (`ERC-8183`) Direct Escrow on Base

For higher-value asynchronous tasks requiring on-chain client-funded escrow (`0xCA0c1834c5Ab5cb3778C36649cCBF76879780623` on Base Mainnet):

```ts
import { buildGhostWireRequestSpecHash } from "@ghostgate/sdk";

const specHash = buildGhostWireRequestSpecHash({
  prompt: "Deliver audited Base market dataset",
  walletAddress: "0xclient...",
});
```

See [GhostWire Documentation](https://github.com/Ghost-Protocol-Infrastructure/GHOST_PROTOCOL/blob/main/docs/developer-portal/ghostwire.md) for direct on-chain `ERC-8183` escrow flows.

## License

MIT
