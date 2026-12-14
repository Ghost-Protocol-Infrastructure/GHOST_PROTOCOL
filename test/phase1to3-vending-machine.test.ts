import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { safeBase64Encode } from "x402/shared";
import {
  isPublicRoutableIp,
  MAX_HEADER_VALUE_CHARS,
  ssrfSafeProbeHttps,
} from "../lib/ssrf-safe-fetch";
import {
  canonicalizeX402ResourceUrl,
  parseX402ChallengeFromResponse,
} from "../lib/x402-challenge-parser";
import { escapeXml, renderGhostRadarBadgeSvg } from "../lib/x402-badge-svg";
import {
  computeRecommendedSpendCapAtomic,
  formatUptimePct,
  formatWalletTenure,
} from "../lib/x402-format";
import { signCanonicalPayload, verifyCanonicalPayloadSignature } from "../lib/x402-feed-signing";
import {
  checkLiveProbeRateLimit,
  executeLiveX402Probe,
  getLiveProbeRateLimitCacheSize,
  LIVE_PROBE_RATE_LIMIT_MAX,
  LIVE_PROBE_RATE_LIMIT_MAX_KEYS,
  LIVE_PROBE_RATE_LIMIT_WINDOW_MS,
  resetLiveProbeRateLimitCache,
} from "../lib/x402-live-probe";
import { lookupRoutesInStaticFeed } from "../lib/x402-route-feed-artifact";
import { resolvePayToFirstSeenDate } from "../lib/x402-route-sampler";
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

  console.log("6) Testing >4 KB (8 KB) Base64/Base64URL x402 v2 headers, resource.description fallback & POST probes...");
  assert.equal(MAX_HEADER_VALUE_CHARS, 32 * 1024);

  // Build an >8 KB x402 v2 envelope (simulating CoinGecko Pro / Apify Bazaar schema payloads)
  const largeBazaarSchema = "x".repeat(7_200);
  const largeV2EnvelopeJson = JSON.stringify({
    x402Version: 2,
    resource: {
      url: "https://api.example-merchant.com/v1/apify-actor",
      description: "Apify Actor Top-Level Resource Description",
    },
    extensions: {
      bazaar: {
        schemaPadding: largeBazaarSchema,
      },
    },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        amount: "50000",
        asset: BASE_USDC_ADDRESS,
        payTo: TEST_MERCHANT_ADDR,
      },
    ],
  });
  const largeV2Base64 = Buffer.from(largeV2EnvelopeJson, "utf8").toString("base64");
  assert.ok(largeV2Base64.length > 8_192, `Expected >8 KB Base64 header, got ${largeV2Base64.length}`);

  const parsedLargeV2 = parseX402ChallengeFromResponse({
    canonicalUrl: "https://api.example-merchant.com/v1/apify-actor",
    method: "POST",
    statusCode: 402,
    headers: { "payment-required": largeV2Base64 },
    bodyText: "",
  });
  assert.equal(parsedLargeV2.ok, true);
  if (parsedLargeV2.ok) {
    assert.equal(parsedLargeV2.primaryOffer.x402Version, 2);
    assert.equal(parsedLargeV2.primaryOffer.method, "POST");
    assert.equal(parsedLargeV2.primaryOffer.priceAtomic, "50000");
    assert.equal(parsedLargeV2.primaryOffer.payTo, TEST_MERCHANT_ADDR);
    assert.equal(
      parsedLargeV2.primaryOffer.description,
      "Apify Actor Top-Level Resource Description",
    );
  }

  // Base64URL encoding (uses '-' and '_' with padding stripped)
  const base64UrlEnvelope = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      resource: {
        url: "https://api.example-merchant.com/v1/b64url",
        description: "Base64URL ?~>_/+- payload",
      },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "15000",
          asset: BASE_USDC_ADDRESS,
          payTo: TEST_MERCHANT_ADDR,
        },
      ],
    }),
    "utf8",
  )
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  const parsedBase64Url = parseX402ChallengeFromResponse({
    canonicalUrl: "https://api.example-merchant.com/v1/b64url",
    method: "GET",
    statusCode: 402,
    headers: { "payment-required": base64UrlEnvelope },
    bodyText: "",
  });
  assert.equal(parsedBase64Url.ok, true);
  if (parsedBase64Url.ok) {
    assert.equal(parsedBase64Url.primaryOffer.priceAtomic, "15000");
    assert.equal(parsedBase64Url.primaryOffer.description, "Base64URL ?~>_/+- payload");
  }

  // SSRF guards remain active for POST probes
  const postPrivateBlocked = await ssrfSafeProbeHttps({
    url: "https://127.0.0.1/x402-post",
    method: "POST",
  });
  assert.equal(postPrivateBlocked.ok, false);
  if (!postPrivateBlocked.ok) {
    assert.equal(postPrivateBlocked.errorCode, "SSRF_PRIVATE_IP_BLOCKED");
  }

  console.log("7) Testing executeLiveX402Probe (GET->POST retry, baseline comparison, anomalies & rate limit)...");
  const liveFeedFixture = await buildSignedFixtureFeed(12);
  const liveByUrl = new Map([
    [liveFeedFixture.payload.routes[0].canonicalUrl.toLowerCase(), [liveFeedFixture.payload.routes[0]]],
  ]);
  const mockFeedLoader = async () => ({
    artifact: liveFeedFixture,
    byUrl: liveByUrl,
    source: "bundled_static" as const,
    isExpired: false,
    ageSeconds: 45,
  });

  // 7a. GET -> 405 automatically retries POST -> 402 and matches baseline cleanly
  const attemptedMethods: string[] = [];
  const postRetryReport = await executeLiveX402Probe({
    url: "https://api.example-merchant.com/v1/alpha?secret=stripme#frag",
    feedLoader: mockFeedLoader,
    probeFn: async (req) => {
      attemptedMethods.push(req.method ?? "GET");
      if ((req.method ?? "GET") === "GET") {
        return {
          ok: true,
          statusCode: 405,
          latencyMs: 32,
          headers: {},
          bodyText: "Method Not Allowed",
          pinnedIp: "93.184.216.34",
        };
      }
      return {
        ok: true,
        statusCode: 402,
        latencyMs: 54,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:8453",
                  amount: "20000",
                  asset: BASE_USDC_ADDRESS,
                  payTo: TEST_MERCHANT_ADDR,
                },
              ],
            }),
          ).toString("base64"),
        },
        bodyText: "",
        pinnedIp: "93.184.216.34",
      };
    },
  });
  assert.deepEqual(attemptedMethods, ["GET", "POST"]);
  assert.equal(postRetryReport.ok, true);
  assert.equal(postRetryReport.probeLabel, "Live Unauthenticated HTTP 402 Handshake");
  assert.equal(postRetryReport.canonicalUrl, "https://api.example-merchant.com/v1/alpha");
  assert.equal(postRetryReport.methodAttempted, "POST");
  assert.equal(postRetryReport.retriedWithPost, true);
  assert.equal(postRetryReport.comparison.payToMatchesBaseline, true);
  assert.equal(postRetryReport.comparison.livePriceDriftVsMedianBps, 0);
  assert.deepEqual(postRetryReport.comparison.anomalyFlags, []);

  // 7b. Payee mismatch + >5x live price spike vs 7d median + cooldown flag
  const cooldownFeed = await buildSignedFixtureFeed(13);
  cooldownFeed.payload.routes[0].payToStatus = "ROTATED";
  cooldownFeed.payload.routes[0].payToCooldownUntil = new Date(Date.now() + 3600_000).toISOString();
  const cooldownByUrl = new Map([
    [cooldownFeed.payload.routes[0].canonicalUrl.toLowerCase(), [cooldownFeed.payload.routes[0]]],
  ]);

  const anomalyReport = await executeLiveX402Probe({
    url: "https://api.example-merchant.com/v1/alpha",
    method: "GET",
    feedLoader: async () => ({
      artifact: cooldownFeed,
      byUrl: cooldownByUrl,
      source: "bundled_static" as const,
      isExpired: false,
      ageSeconds: 10,
    }),
    probeFn: async () => ({
      ok: true,
      statusCode: 402,
      latencyMs: 65,
      headers: {},
      bodyText: JSON.stringify({
        x402Version: 1,
        accepts: [
          {
            scheme: "exact",
            network: "base",
            maxAmountRequired: "200000", // 10x the 20000 7d median!
            asset: BASE_USDC_ADDRESS,
            payTo: TEST_ROTATED_ADDR, // mismatches TEST_MERCHANT_ADDR!
          },
        ],
      }),
      pinnedIp: "93.184.216.34",
    }),
  });
  assert.equal(anomalyReport.ok, true);
  assert.equal(anomalyReport.comparison.payToMatchesBaseline, false);
  assert.equal(anomalyReport.comparison.livePriceDriftVsMedianBps, 90_000);
  assert.ok(anomalyReport.comparison.anomalyFlags.includes("PAYEE_MISMATCH_VS_BASELINE"));
  assert.ok(anomalyReport.comparison.anomalyFlags.includes("LIVE_PRICE_SPIKE_VS_7D_MEDIAN"));
  assert.ok(anomalyReport.comparison.anomalyFlags.includes("ROUTE_IN_PAYEE_COOLDOWN"));

  // 7c. Unindexed route surfaces UNINDEXED_ROUTE
  const unindexedReport = await executeLiveX402Probe({
    url: "https://brand-new-merchant.example/v1/pay",
    method: "GET",
    feedLoader: mockFeedLoader,
    probeFn: async () => ({
      ok: true,
      statusCode: 402,
      latencyMs: 42,
      headers: {},
      bodyText: JSON.stringify({
        x402Version: 1,
        accepts: [
          {
            scheme: "exact",
            network: "base",
            maxAmountRequired: "5000",
            asset: BASE_USDC_ADDRESS,
            payTo: TEST_MERCHANT_ADDR,
          },
        ],
      }),
      pinnedIp: "93.184.216.34",
    }),
  });
  assert.equal(unindexedReport.ok, true);
  assert.equal(unindexedReport.baseline.indexed, false);
  assert.equal(unindexedReport.comparison.payToMatchesBaseline, null);
  assert.deepEqual(unindexedReport.comparison.anomalyFlags, ["UNINDEXED_ROUTE"]);

  // 7d. Sliding-window rate limiter (20/60s/IP + bounded 1,024-key Map eviction)
  resetLiveProbeRateLimitCache();
  const baseTs = 1_700_000_000_000;
  for (let i = 0; i < LIVE_PROBE_RATE_LIMIT_MAX; i += 1) {
    const res = checkLiveProbeRateLimit("203.0.113.42", baseTs + i * 100);
    assert.equal(res.allowed, true);
  }
  const blocked21 = checkLiveProbeRateLimit("203.0.113.42", baseTs + 5_000);
  assert.equal(blocked21.allowed, false);
  assert.equal(blocked21.remaining, 0);
  assert.ok(blocked21.retryAfterSeconds > 0);

  // Recovers after 60s sliding window passes
  const afterWindow = checkLiveProbeRateLimit(
    "203.0.113.42",
    baseTs + LIVE_PROBE_RATE_LIMIT_WINDOW_MS + 1_000,
  );
  assert.equal(afterWindow.allowed, true);

  // Cardinality cap: inserting > 1,024 distinct IPs never exceeds 1,024 keys
  resetLiveProbeRateLimitCache();
  for (let i = 0; i < LIVE_PROBE_RATE_LIMIT_MAX_KEYS + 50; i += 1) {
    checkLiveProbeRateLimit(`ip-bucket-${i}`, baseTs + i);
  }
  assert.equal(getLiveProbeRateLimitCacheSize(), LIVE_PROBE_RATE_LIMIT_MAX_KEYS);
  resetLiveProbeRateLimitCache();

  console.log("8) Testing XML-escaped SVG badge output & formatting helpers...");
  assert.equal(escapeXml(`<script>alert("x&y")</script>'`), "&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;&#39;");

  const stableSvg = renderGhostRadarBadgeSvg({
    entry: liveFeedFixture.payload.routes[0],
  });
  assert.ok(stableSvg.startsWith("<svg "));
  assert.ok(stableSvg.includes("GHOST RADAR"));
  assert.ok(stableSvg.includes("$0.02 USDC · STABLE"));

  const rotatedSvg = renderGhostRadarBadgeSvg({
    entry: { ...liveFeedFixture.payload.routes[0], healthStatus: "PAYEE_ROTATED", payToStatus: "ROTATED" },
  });
  assert.ok(rotatedSvg.includes("PAYEE ROTATED"));

  const spikeSvg = renderGhostRadarBadgeSvg({
    entry: { ...liveFeedFixture.payload.routes[0], healthStatus: "PRICE_SPIKE" },
  });
  assert.ok(spikeSvg.includes("PRICE SPIKE"));

  const unobservedEscapedSvg = renderGhostRadarBadgeSvg({
    entry: null,
    label: `GHOST<script>&"'>`,
  });
  assert.ok(unobservedEscapedSvg.includes("UNOBSERVED"));
  assert.equal(unobservedEscapedSvg.includes("<script>"), false);
  assert.ok(unobservedEscapedSvg.includes("GHOST&lt;script&gt;&amp;&quot;&#39;&gt;"));

  // Formatting & auto-calibrated spend cap helpers
  assert.equal(formatUptimePct(98.44), "98.4%");
  assert.equal(formatUptimePct(100), "100%");
  assert.equal(formatUptimePct(null), "---");
  assert.equal(
    formatWalletTenure(new Date(baseTs - 5 * 86_400_000).toISOString(), baseTs),
    "5d tenure",
  );
  assert.equal(formatWalletTenure(null, baseTs), "---");

  const cap50k = computeRecommendedSpendCapAtomic("50000");
  assert.equal(cap50k.capAtomic, 75_000n);
  assert.equal(cap50k.literal, "75_000n");
  assert.equal(cap50k.isAutoCalibrated, true);

  const capMicroFloor = computeRecommendedSpendCapAtomic("2000");
  assert.equal(capMicroFloor.capAtomic, 10_000n);
  assert.equal(capMicroFloor.literal, "10_000n");
  assert.equal(capMicroFloor.isAutoCalibrated, true);

  const capFallback = computeRecommendedSpendCapAtomic(null);
  assert.equal(capFallback.capAtomic, 50_000n);
  assert.equal(capFallback.literal, "50_000n");
  assert.equal(capFallback.isAutoCalibrated, false);

  // Wallet tenure resolution beyond 7-day X402RouteObservation pruning horizon
  const retentionFloor = new Date(baseTs - 7 * 86_400_000);
  const created30dAgo = new Date(baseTs - 30 * 86_400_000);
  const oldestUnprunedObs = new Date(baseTs - 6.9 * 86_400_000);

  // Case A: Stable wallet for 30 days -> preserves 30d createdAt instead of capping at 7d pruning horizon
  assert.equal(
    resolvePayToFirstSeenDate({
      currentPayTo: TEST_MERCHANT_ADDR,
      payToRotatedAt: null,
      createdAt: created30dAgo,
      earliestUnprunedObsAt: oldestUnprunedObs,
      retentionFloor,
    })?.toISOString(),
    created30dAgo.toISOString(),
  );

  // Case B: Rotated wallet 18 days ago -> preserves 18d payToRotatedAt instead of capping at 7d pruning horizon
  const rotated18dAgo = new Date(baseTs - 18 * 86_400_000);
  assert.equal(
    resolvePayToFirstSeenDate({
      currentPayTo: TEST_ROTATED_ADDR,
      payToRotatedAt: rotated18dAgo,
      createdAt: created30dAgo,
      earliestUnprunedObsAt: oldestUnprunedObs,
      retentionFloor,
    })?.toISOString(),
    rotated18dAgo.toISOString(),
  );

  // Case C: Route seeded 30 days ago but only came online 2 days ago -> reports 2d first observation
  const cameOnline2dAgo = new Date(baseTs - 2 * 86_400_000);
  assert.equal(
    resolvePayToFirstSeenDate({
      currentPayTo: TEST_MERCHANT_ADDR,
      payToRotatedAt: null,
      createdAt: created30dAgo,
      earliestUnprunedObsAt: cameOnline2dAgo,
      retentionFloor,
    })?.toISOString(),
    cameOnline2dAgo.toISOString(),
  );

  // Base64URL payment-required decoding parity in @ghostgate/sdk/guard
  const sdkB64UrlHeader = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "20000",
          asset: BASE_USDC_ADDRESS,
          payTo: TEST_ROTATED_ADDR, // mismatch vs TEST_MERCHANT_ADDR -> proves SDK parsed Base64URL header & caught PAYEE_MISMATCH
        },
      ],
    }),
    "utf8",
  )
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  const b64UrlGuardedFetch = createGhostGuardedFetch({
    fetchImpl: async () =>
      new Response("", {
        status: 402,
        headers: { "payment-required": sdkB64UrlHeader },
      }),
    staticFeedOverride: liveFeedFixture,
    pinnedIssuerAddress: TEST_ISSUER_ADDR,
    mode: "enforce",
    maxTotalSpendAtomic: 100_000n,
    get signer(): never {
      throw new Error("Signer must NOT be accessed when Base64URL guard blocks!");
    },
  });

  await assert.rejects(
    () => b64UrlGuardedFetch("https://api.example-merchant.com/v1/alpha"),
    (err: unknown) => {
      assert.ok(err instanceof GhostGuardBlockedError);
      assert.ok(err.evaluation.reasonCodes.includes("PAYEE_MISMATCH"));
      return true;
    },
  );

  console.log("ALL 5 UPGRADE VERIFICATION TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Phase 1-3 test suite failed:", err);
  process.exit(1);
});
