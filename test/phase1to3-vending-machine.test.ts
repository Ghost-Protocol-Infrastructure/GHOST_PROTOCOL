import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { safeBase64Encode } from "x402/shared";
import { isPublicRoutableIp, ssrfSafeProbeHttps } from "../lib/ssrf-safe-fetch";
import {
  canonicalizeX402ResourceUrl,
  parseX402ChallengeFromResponse,
} from "../lib/x402-challenge-parser";
import { signCanonicalPayload, verifyCanonicalPayloadSignature } from "../lib/x402-feed-signing";
import { lookupRoutesInStaticFeed } from "../lib/x402-route-feed-artifact";
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_USDC_ADDRESS,
  GHOST_ROUTE_FEED_SCHEMA_VERSION,
  type GhostRouteFeedArtifact,
} from "../lib/x402-route-feed-types";
import {
  executePaidPreflightFlow,
  type PreflightFacilitatorAdapter,
} from "../lib/x402-preflight-service";
import { prisma } from "../lib/db";
import {
  createGhostGuardedFetch,
  GhostGuardBlockedError,
  verifyGhostRouteFeedArtifact,
} from "../packages/sdk/src/guard";

const TEST_ISSUER_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const TEST_BUYER_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const TEST_ISSUER_ADDR = privateKeyToAccount(TEST_ISSUER_KEY).address.toLowerCase();
const TEST_BUYER_ADDR = privateKeyToAccount(TEST_BUYER_KEY).address.toLowerCase();
const TEST_MERCHANT_ADDR = "0x17cd53c04d707ef0dd615ef56c633f02915a7905";
const TEST_ROTATED_ADDR = "0x7284d41b5b852f2bd4c99bdf95043d84452d299c";

const buildSignedFixtureFeed = async (sequence = 7, now = Date.now()): Promise<GhostRouteFeedArtifact> => {
  const payload: GhostRouteFeedArtifact["payload"] = {
    schemaVersion: GHOST_ROUTE_FEED_SCHEMA_VERSION,
    issuerAddress: TEST_ISSUER_ADDR,
    keyId: "test-key-v1",
    sequence,
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 3600_000).toISOString(),
    chainId: BASE_MAINNET_CHAIN_ID,
    totalRoutes: 1,
    liveObservedRoutes: 1,
    payeeRotatedRoutes: 0,
    priceSpikeRoutes: 0,
    routes: [
      {
        routeKey: "x402_test_route_1",
        canonicalUrl: "https://api.example-merchant.com/v1/alpha",
        method: "GET",
        scheme: "exact",
        x402Version: 2,
        chainId: 8453,
        networkLabel: "eip155:8453",
        asset: "USDC",
        assetAddress: BASE_USDC_ADDRESS,
        offerIdentity: "exact:8453:USDC",
        discoverySource: "CDP_CATALOG",
        agentId: "18755",
        title: "Alpha Feed",
        description: "Test route",
        observedTermsLabel: "Observed Payment Terms",
        currentPayTo: TEST_MERCHANT_ADDR,
        previousPayTo: null,
        payToStatus: "STABLE",
        payToRotatedAt: null,
        payToCooldownUntil: null,
        latestPriceAtomic: "20000",
        median7dPriceAtomic: "20000",
        sampleCount7d: 12,
        priceDriftBps: 0,
        priceSpikeDetectedAt: null,
        healthStatus: "OBSERVED_OK",
        lastHttpStatus: 402,
        lastLatencyMs: 95,
        lastAttemptAt: new Date(now - 60_000).toISOString(),
        lastValidObservationAt: new Date(now - 60_000).toISOString(),
      },
    ],
  };

  const verification = await signCanonicalPayload({
    payload: payload as unknown as Record<string, unknown>,
    privateKey: TEST_ISSUER_KEY,
  });

  return { payload, verification };
};

const makeMockPaymentHeader = (payer: string, nonceHex: string): string => {
  return safeBase64Encode(
    JSON.stringify({
      x402Version: 1,
      scheme: "exact",
      network: "base",
      payload: {
        signature: `0x${"ab".repeat(65)}`,
        authorization: {
          from: payer,
          to: "0x6D1F2814fC91971dB8b58A124eBfeB8bC7504c6f",
          value: "10000",
          validAfter: "0",
          validBefore: String(Math.floor(Date.now() / 1000) + 300),
          nonce: nonceHex,
        },
      },
    }),
  );
};

async function runTests() {
  console.log("1) Testing SSRF IP & URL blocks...");
  assert.equal(isPublicRoutableIp("127.0.0.1"), false);
  assert.equal(isPublicRoutableIp("10.0.0.5"), false);
  assert.equal(isPublicRoutableIp("169.254.169.254"), false);
  assert.equal(isPublicRoutableIp("100.64.1.1"), false);
  assert.equal(isPublicRoutableIp("192.168.1.1"), false);
  assert.equal(isPublicRoutableIp("::1"), false);
  assert.equal(isPublicRoutableIp("::ffff:127.0.0.1"), false);
  assert.equal(isPublicRoutableIp("fc00::1"), false);
  assert.equal(isPublicRoutableIp("8.8.8.8"), true);

  const nonHttps = await ssrfSafeProbeHttps({ url: "http://8.8.8.8/test" });
  assert.equal(nonHttps.ok, false);
  if (!nonHttps.ok) assert.equal(nonHttps.errorCode, "SSRF_NON_HTTPS_BLOCKED");

  const loopbackProbe = await ssrfSafeProbeHttps({ url: "https://127.0.0.1/secret" });
  assert.equal(loopbackProbe.ok, false);
  if (!loopbackProbe.ok) assert.equal(loopbackProbe.errorCode, "SSRF_PRIVATE_IP_BLOCKED");

  console.log("2) Testing lossless x402 v1 & v2 challenge parsing & secret query stripping...");
  assert.equal(
    canonicalizeX402ResourceUrl("https://API.Example.com/v1//quote?apiKey=secret123#frag"),
    "https://api.example.com/v1/quote",
  );

  const v2Header = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "50000",
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          payTo: TEST_MERCHANT_ADDR,
        },
      ],
    }),
  ).toString("base64");

  const parsedV2 = parseX402ChallengeFromResponse({
    canonicalUrl: "https://api.example-merchant.com/v1/alpha",
    statusCode: 402,
    headers: { "payment-required": v2Header },
    bodyText: "",
  });
  assert.equal(parsedV2.ok, true);
  if (parsedV2.ok) {
    assert.equal(parsedV2.primaryOffer.x402Version, 2);
    assert.equal(parsedV2.primaryOffer.priceAtomic, "50000");
    assert.equal(parsedV2.primaryOffer.payTo, TEST_MERCHANT_ADDR);
  }

  // Conflicting v1 + v2 must be rejected
  const conflicting = parseX402ChallengeFromResponse({
    canonicalUrl: "https://api.example-merchant.com/v1/alpha",
    statusCode: 402,
    headers: { "payment-required": v2Header },
    bodyText: JSON.stringify({
      x402Version: 1,
      accepts: [
        {
          scheme: "exact",
          network: "base",
          maxAmountRequired: "999999",
          asset: BASE_USDC_ADDRESS,
          payTo: TEST_ROTATED_ADDR,
        },
      ],
    }),
  });
  assert.equal(conflicting.ok, false);
  if (!conflicting.ok) assert.equal(conflicting.errorCode, "CONFLICTING_V1_V2_ENVELOPES");

  console.log("3) Testing cryptographic feed signing, rollback rejection, and zero-DB lookup...");
  const feed = await buildSignedFixtureFeed(7);
  assert.equal(
    await verifyCanonicalPayloadSignature({
      payload: feed.payload as unknown as Record<string, unknown>,
      artifactHash: feed.verification.artifactHash,
      signature: feed.verification.signature,
      expectedIssuerAddress: TEST_ISSUER_ADDR,
    }),
    true,
  );
  assert.equal(
    await verifyGhostRouteFeedArtifact({
      artifact: feed,
      pinnedIssuerAddress: TEST_ISSUER_ADDR,
      minSequence: 8, // rollback attempt
    }),
    false,
  );

  const byUrl = new Map([[feed.payload.routes[0].canonicalUrl.toLowerCase(), [feed.payload.routes[0]]]]);
  const miss = lookupRoutesInStaticFeed({
    artifact: feed,
    byUrl,
    routeOrQuery: "https://nonexistent.invalid/random",
  });
  assert.equal(miss.matches.length, 0);

  console.log("4) Testing @ghostgate/sdk/guard pre-signing interception (payee mismatch & price spike block BEFORE signing)...");
  let signerInvoked = false;
  const fakeMutated402Fetch: typeof globalThis.fetch = async () => {
    return new Response(
      JSON.stringify({
        x402Version: 1,
        accepts: [
          {
            scheme: "exact",
            network: "base",
            maxAmountRequired: "20000",
            asset: BASE_USDC_ADDRESS,
            payTo: TEST_ROTATED_ADDR, // unexpected drainer payTo!
          },
        ],
      }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
  };

  const guardedFetch = createGhostGuardedFetch({
    fetchImpl: fakeMutated402Fetch,
    staticFeedOverride: feed,
    pinnedIssuerAddress: TEST_ISSUER_ADDR,
    mode: "enforce",
    maxTotalSpendAtomic: "100000",
    // Trap: if guard ever reaches getSigner(), fail immediately
    get signer(): never {
      signerInvoked = true;
      throw new Error("Signer must NOT be accessed when guard blocks!");
    },
  });

  await assert.rejects(
    () => guardedFetch("https://api.example-merchant.com/v1/alpha"),
    (err: unknown) => {
      assert.ok(err instanceof GhostGuardBlockedError);
      assert.equal(err.evaluation.decision, "HOLD");
      assert.ok(err.evaluation.reasonCodes.includes("PAYEE_MISMATCH"));
      return true;
    },
  );
  assert.equal(signerInvoked, false);

  console.log("5) Testing paid preflight gates, concurrent last-slot cap, body-mutation 409, and mid-settlement crash recovery...");
  process.env.GHOST_TRUST_ISSUER_PRIVATE_KEY = TEST_ISSUER_KEY;
  const testMonthDate = new Date("2099-11-15T12:00:00.000Z"); // isolated test billing month 2099-11
  const testBillingMonth = "2099-11";

  await prisma.x402PreflightPurchase.deleteMany({ where: { billingMonth: testBillingMonth } });
  await prisma.x402PreflightQuotaWindow.deleteMany({ where: { billingMonth: testBillingMonth } });

  try {
    // 5a. Gate off -> 503 before soliciting payment
    const gateClosedRes = await executePaidPreflightFlow({
      resourceUrl: "https://ghostprotocol.cc/api/trust/preflight",
      rawBody: {
        resource: "https://api.example-merchant.com/v1/alpha",
        payTo: TEST_MERCHANT_ADDR,
        assetAddress: BASE_USDC_ADDRESS,
        chainId: 8453,
        amountAtomic: "20000",
      },
      paymentHeader: null,
      env: { GHOST_PAID_PREFLIGHT_ENABLED: "false" },
      now: testMonthDate,
    });
    assert.equal(gateClosedRes.status, 503);
    assert.equal(gateClosedRes.body.errorCode, "PAID_PREFLIGHT_DISABLED");

    // 5b. Crash on first settle(), then retry identical request -> resumes same purchaseId & quota slot!
    let shouldCrashNextSettle = true;
    const mockFacilitator: PreflightFacilitatorAdapter = {
      supported: async () => ({ kinds: [{ x402Version: 1, scheme: "exact", network: "base" }] }),
      verify: async () => ({ isValid: true, payer: TEST_BUYER_ADDR }),
      settle: async () => {
        if (shouldCrashNextSettle) {
          shouldCrashNextSettle = false;
          throw new Error("Simulated network drop after facilitator broadcast");
        }
        return {
          success: true,
          transaction: `0x${"11".repeat(32)}`,
          payer: TEST_BUYER_ADDR,
        };
      },
    };

    const enabledEnv = {
      GHOST_PAID_PREFLIGHT_ENABLED: "true",
      GHOST_COMMERCIAL_HOST_VERIFIED: "true",
      GHOST_FACILITATOR_ZERO_BILL_VERIFIED: "true",
    };

    const feed2099 = await buildSignedFixtureFeed(7, testMonthDate.getTime());
    const byUrl2099 = new Map([
      [feed2099.payload.routes[0].canonicalUrl.toLowerCase(), [feed2099.payload.routes[0]]],
    ]);
    const feedLoader = async () => ({ artifact: feed2099, byUrl: byUrl2099 });
    const nonce1 = `0x${"a1".repeat(32)}`;
    const header1 = makeMockPaymentHeader(TEST_BUYER_ADDR, nonce1);
    const challengeBody = {
      resource: "https://api.example-merchant.com/v1/alpha",
      payTo: TEST_MERCHANT_ADDR,
      assetAddress: BASE_USDC_ADDRESS,
      chainId: 8453,
      amountAtomic: "20000",
    };

    const crashedAttempt = await executePaidPreflightFlow({
      resourceUrl: "https://ghostprotocol.cc/api/trust/preflight",
      rawBody: challengeBody,
      paymentHeader: header1,
      env: enabledEnv,
      facilitator: mockFacilitator,
      bypassSupportedCache: true,
      feedLoader,
      maxMonthlySlots: 2,
      now: testMonthDate,
    });
    assert.equal(crashedAttempt.status, 503);
    assert.equal(crashedAttempt.body.errorCode, "SETTLEMENT_AMBIGUOUS_RETRYABLE");
    const reservedPurchaseId = crashedAttempt.body.purchaseId;
    assert.ok(typeof reservedPurchaseId === "string" && reservedPurchaseId.startsWith("pf_"));

    // Mutated body with same nonce must 409
    const mutatedReplay = await executePaidPreflightFlow({
      resourceUrl: "https://ghostprotocol.cc/api/trust/preflight",
      rawBody: { ...challengeBody, amountAtomic: "90000" },
      paymentHeader: header1,
      env: enabledEnv,
      facilitator: mockFacilitator,
      feedLoader,
      maxMonthlySlots: 2,
      now: testMonthDate,
    });
    assert.equal(mutatedReplay.status, 409);
    assert.equal(mutatedReplay.body.errorCode, "IDEMPOTENCY_BODY_MISMATCH");

    // Identical retry recovers same purchaseId & slot 1 without burning slot 2!
    const recoveredAttempt = await executePaidPreflightFlow({
      resourceUrl: "https://ghostprotocol.cc/api/trust/preflight",
      rawBody: challengeBody,
      paymentHeader: header1,
      env: enabledEnv,
      facilitator: mockFacilitator,
      feedLoader,
      maxMonthlySlots: 2,
      now: testMonthDate,
    });
    assert.equal(recoveredAttempt.status, 200);
    assert.equal(recoveredAttempt.body.purchaseId, reservedPurchaseId);
    assert.equal((recoveredAttempt.body.verdict as { decision: string }).decision, "ALLOW");

    // 5c. Concurrent race at the FINAL quota slot (maxMonthlySlots = 2; slot 1 is already taken -> only 1 of 4 concurrent requests may win slot 2!)
    const concurrentResults = await Promise.all(
      [1, 2, 3, 4].map((idx) =>
        executePaidPreflightFlow({
          resourceUrl: "https://ghostprotocol.cc/api/trust/preflight",
          rawBody: challengeBody,
          paymentHeader: makeMockPaymentHeader(
            TEST_BUYER_ADDR,
            `0x${String(idx + 10).padStart(64, "0")}`,
          ),
          env: enabledEnv,
          facilitator: mockFacilitator,
          feedLoader,
          maxMonthlySlots: 2,
          now: testMonthDate,
        }),
      ),
    );

    const winners = concurrentResults.filter((r) => r.status === 200);
    const quotaBlocks = concurrentResults.filter(
      (r) => r.status === 503 && r.body.errorCode === "MONTHLY_FREE_QUOTA_EXHAUSTED",
    );
    assert.equal(winners.length, 1);
    assert.equal(quotaBlocks.length, 3);

    const finalQuotaRow = await prisma.x402PreflightQuotaWindow.findUnique({
      where: { billingMonth: testBillingMonth },
    });
    assert.equal(finalQuotaRow?.reservedSlots, 2);
    assert.equal(finalQuotaRow?.settledSlots, 2);
    assert.equal(finalQuotaRow?.ambiguousSlots, 0);
  } finally {
    await prisma.x402PreflightPurchase.deleteMany({ where: { billingMonth: testBillingMonth } });
    await prisma.x402PreflightQuotaWindow.deleteMany({ where: { billingMonth: testBillingMonth } });
    await prisma.$disconnect();
  }

  console.log("ALL PHASE 1-3 SECURITY, QUOTA, AND CRASH-RECOVERY TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Phase 1-3 test suite failed:", err);
  process.exit(1);
});
