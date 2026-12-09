# SDK Reference (`@ghostgate/sdk`)

Install from npm:

```bash
npm install @ghostgate/sdk
```

## Pre-Signing `x402` Guard (`@ghostgate/sdk/guard`)

`createGhostGuardedFetch` wraps `x402-fetch` and evaluates every incoming HTTP `402 Payment Required` challenge against Ghost Protocol's EIP-191 signed Base Mainnet route feed (`ghost-route-feed/v1`) **before** your private key signs an `EIP-3009` USDC authorization.

```ts
import {
  createGhostGuardedFetch,
  GhostGuardBlockedError,
  verifyGhostRouteFeedArtifact,
} from "@ghostgate/sdk/guard";

const guardedFetch = createGhostGuardedFetch({
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  pinnedIssuerAddress: "0x64791187b139098ecdb221c189321611730a543f",
  mode: "enforce", // "enforce" blocks HOLD/STOP; "shadow" logs via onDecision without blocking
  maxTotalSpendAtomic: 50_000n, // Hard $0.05 USDC ceiling per request (6 decimals)
  failOpenUnderAtomic: 5_000n, // Optional: permit unknown micro-routes <= $0.005 USDC
  maxPriceDriftBps: 10_000, // Block >= 2x (+10,000 bps) jump above 7-day observed median
  onDecision: (evaluation) => {
    console.log(evaluation.decision, evaluation.reasonCodes);
  },
});

try {
  const response = await guardedFetch("https://api.example.com/v1/paid-data");
  const data = await response.json();
} catch (error) {
  if (error instanceof GhostGuardBlockedError) {
    console.error("Blocked unsafe x402 payment:", error.evaluation);
  }
}
```

### Decision Outcomes

- `ALLOW` — Challenge matches observed `payTo` wallet continuity, sits within drift bounds, and satisfies `maxTotalSpendAtomic`.
- `HOLD` — Unobserved route (`UNKNOWN_ROUTE`), stale/expired feed (`STALE_FEED`), or recent `payTo` rotation under cooldown (`PAYEE_COOLDOWN`). Blocked in `"enforce"` mode unless explicitly permitted by policy thresholds.
- `STOP` — Hard policy violation: `PAYEE_MISMATCH`, `PRICE_SPIKE`, `EXCEEDS_MAX_SPEND`, `UNSUPPORTED_CHAIN_OR_ASSET`, or invalid feed signature.
