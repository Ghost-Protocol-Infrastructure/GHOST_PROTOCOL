import { randomUUID, createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { useFacilitator as createFacilitatorClient } from "x402/verify";
import { safeBase64Decode, safeBase64Encode } from "x402/shared";
import { PaymentPayloadSchema, type PaymentPayload, type PaymentRequirements } from "x402/types";
import { getAddress, type Address } from "viem";
import { PROTOCOL_TREASURY_FALLBACK_ADDRESS } from "./constants";
import { prisma as defaultPrisma } from "./db";
import { canonicalizeX402ResourceUrl } from "./x402-challenge-parser";
import {
  hashCanonicalJsonPayload,
  resolveGhostFeedSigningIdentity,
  signCanonicalPayload,
} from "./x402-feed-signing";
import {
  evaluateChallengeAgainstStaticFeed,
  loadStaticRouteFeedArtifact,
} from "./x402-route-feed-artifact";
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_USDC_ADDRESS,
  type ChallengeEvaluationInput,
  type GhostPreflightVerdictPayload,
  type GhostRouteFeedArtifact,
  type GhostRouteFeedEntry,
} from "./x402-route-feed-types";

export const DEFAULT_PREFLIGHT_PRICE_USDC_ATOMIC = "10000" as const; // $0.01 USDC
export const DEFAULT_MONTHLY_MAX_QUOTA_SLOTS = 900;
const SUPPORTED_CACHE_TTL_MS = 5 * 60 * 1000;

export type PreflightFacilitatorAdapter = {
  verify: (payload: PaymentPayload, requirements: PaymentRequirements) => Promise<{
    isValid: boolean;
    invalidReason?: string;
    payer?: string;
  }>;
  settle: (payload: PaymentPayload, requirements: PaymentRequirements) => Promise<{
    success: boolean;
    errorReason?: string;
    transaction?: string;
    payer?: string;
  }>;
  supported: () => Promise<{
    kinds?: Array<{ x402Version?: number; scheme?: string; network?: string }>;
  }>;
};

let cachedSupportedOk: { ok: boolean; checkedAtMs: number } | null = null;

export const resolveCurrentBillingMonthUtc = (now = new Date()): string => {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
};

export const buildGhostPreflightPaymentRequirements = (resourceUrl: string): PaymentRequirements => {
  const configuredPayTo = process.env.GHOST_PREFLIGHT_PAY_TO_ADDRESS?.trim();
  let payTo: Address = PROTOCOL_TREASURY_FALLBACK_ADDRESS;
  if (configuredPayTo && /^0x[a-fA-F0-9]{40}$/.test(configuredPayTo)) {
    payTo = getAddress(configuredPayTo as Address);
  }

  return {
    scheme: "exact",
    network: "base",
    maxAmountRequired: DEFAULT_PREFLIGHT_PRICE_USDC_ATOMIC,
    resource: resourceUrl,
    description: "Ghost Protocol x402 challenge-bound preflight verdict ($0.01 USDC on Base).",
    mimeType: "application/json",
    payTo,
    maxTimeoutSeconds: 120,
    asset: getAddress(BASE_USDC_ADDRESS as Address),
    extra: {
      name: "USD Coin",
      version: "2",
    },
  };
};

export const buildDefaultFacilitatorAdapter = (): PreflightFacilitatorAdapter | null => {
  const url = process.env.GHOST_X402_FACILITATOR_URL?.trim();
  if (!url || !url.startsWith("https://")) return null;

  const bearerToken = process.env.GHOST_X402_FACILITATOR_BEARER_TOKEN?.trim();
  const client = createFacilitatorClient({
    url: url as `${string}://${string}`,
    createAuthHeaders: bearerToken
      ? async () => ({
          verify: { Authorization: `Bearer ${bearerToken}` },
          settle: { Authorization: `Bearer ${bearerToken}` },
          supported: { Authorization: `Bearer ${bearerToken}` },
        })
      : undefined,
  });

  return {
    verify: async (payload, req) => client.verify(payload, req),
    settle: async (payload, req) => client.settle(payload, req),
    supported: async () => client.supported(),
  };
};

export const checkCommercialPreflightGates = async (options?: {
  env?: Record<string, string | undefined>;
  facilitator?: PreflightFacilitatorAdapter | null;
  bypassSupportedCache?: boolean;
}): Promise<{ ok: true; facilitator: PreflightFacilitatorAdapter } | { ok: false; errorCode: string; reason: string }> => {
  const env = options?.env ?? process.env;
  if (env.GHOST_PAID_PREFLIGHT_ENABLED?.trim().toLowerCase() !== "true") {
    return {
      ok: false,
      errorCode: "PAID_PREFLIGHT_DISABLED",
      reason: "Paid x402 preflight is disabled while running in non-commercial Free Radar mode. Use GET /api/trust/feed or GET /api/trust/lookup.",
    };
  }
  if (env.GHOST_COMMERCIAL_HOST_VERIFIED?.trim().toLowerCase() !== "true") {
    return {
      ok: false,
      errorCode: "COMMERCIAL_HOST_GATE_CLOSED",
      reason: "Commercial hosting eligibility gate is not verified for this deployment.",
    };
  }
  if (env.GHOST_FACILITATOR_ZERO_BILL_VERIFIED?.trim().toLowerCase() !== "true") {
    return {
      ok: false,
      errorCode: "FACILITATOR_ZERO_BILL_GATE_CLOSED",
      reason: "Facilitator account zero-bill hard-stop verification gate is not enabled.",
    };
  }

  const facilitator = options?.facilitator !== undefined ? options.facilitator : buildDefaultFacilitatorAdapter();
  if (!facilitator) {
    return {
      ok: false,
      errorCode: "FACILITATOR_UNCONFIGURED",
      reason: "Facilitator endpoint is not configured.",
    };
  }

  const nowMs = Date.now();
  if (options?.bypassSupportedCache || !cachedSupportedOk || nowMs - cachedSupportedOk.checkedAtMs > SUPPORTED_CACHE_TTL_MS) {
    try {
      const sup = await facilitator.supported();
      const kinds = Array.isArray(sup?.kinds) ? sup.kinds : [];
      const supportsBaseExact = kinds.some(
        (k) =>
          k?.scheme === "exact" &&
          (k?.network === "base" || k?.network === "eip155:8453") &&
          (k?.x402Version === 1 || k?.x402Version === undefined),
      );
      cachedSupportedOk = { ok: supportsBaseExact, checkedAtMs: nowMs };
    } catch {
      cachedSupportedOk = { ok: false, checkedAtMs: nowMs };
    }
  }

  if (!cachedSupportedOk.ok) {
    return {
      ok: false,
      errorCode: "FACILITATOR_NETWORK_UNSUPPORTED",
      reason: "Facilitator /supported did not advertise compatible v1 exact Base settlement.",
    };
  }

  return { ok: true, facilitator };
};

export const normalizeChallengeRequestInput = (body: unknown): ChallengeEvaluationInput | null => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const rec = (
    "challenge" in body && typeof (body as { challenge?: unknown }).challenge === "object" && (body as { challenge?: unknown }).challenge !== null
      ? (body as { challenge: Record<string, unknown> }).challenge
      : body
  ) as Record<string, unknown>;

  const rawResource = typeof rec.resource === "string" ? rec.resource.trim() : "";
  const canonicalResource = canonicalizeX402ResourceUrl(rawResource);
  if (!canonicalResource) return null;

  const rawPayTo = typeof rec.payTo === "string" ? rec.payTo.trim() : "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(rawPayTo)) return null;
  let payTo: string;
  try {
    payTo = getAddress(rawPayTo as Address).toLowerCase();
  } catch {
    return null;
  }

  const rawAsset = typeof rec.assetAddress === "string" ? rec.assetAddress.trim() : typeof rec.asset === "string" ? rec.asset.trim() : BASE_USDC_ADDRESS;
  const assetAddress =
    rawAsset.toUpperCase() === "USDC"
      ? BASE_USDC_ADDRESS
      : /^0x[a-fA-F0-9]{40}$/.test(rawAsset)
        ? getAddress(rawAsset as Address).toLowerCase()
        : null;
  if (!assetAddress) return null;

  const chainIdRaw = rec.chainId;
  const chainId =
    typeof chainIdRaw === "number" && Number.isInteger(chainIdRaw)
      ? chainIdRaw
      : typeof chainIdRaw === "string" && /^\d+$/.test(chainIdRaw.trim())
        ? Number.parseInt(chainIdRaw.trim(), 10)
        : BASE_MAINNET_CHAIN_ID;

  const rawAmount = rec.amountAtomic ?? rec.maxAmountRequired ?? rec.amount;
  const amountAtomic =
    typeof rawAmount === "string" && /^\d+$/.test(rawAmount.trim()) && rawAmount.trim() !== "0"
      ? rawAmount.trim().replace(/^0+/, "")
      : typeof rawAmount === "number" && Number.isSafeInteger(rawAmount) && rawAmount > 0
        ? String(rawAmount)
        : null;
  if (!amountAtomic) return null;

  const rawCap = rec.buyerCapAtomic;
  const buyerCapAtomic =
    typeof rawCap === "string" && /^\d+$/.test(rawCap.trim())
      ? rawCap.trim()
      : typeof rawCap === "number" && Number.isSafeInteger(rawCap) && rawCap >= 0
        ? String(rawCap)
        : null;

  const method = typeof rec.method === "string" && rec.method.trim() ? rec.method.trim().toUpperCase() : "GET";
  const scheme = typeof rec.scheme === "string" && rec.scheme.trim() ? rec.scheme.trim().toLowerCase() : "exact";

  return {
    resource: canonicalResource,
    method,
    scheme,
    chainId,
    assetAddress,
    payTo,
    amountAtomic,
    buyerCapAtomic,
    preflightFeeAtomic: DEFAULT_PREFLIGHT_PRICE_USDC_ATOMIC,
  };
};

const extractEvmAuthorizationIdentity = (
  paymentPayload: PaymentPayload,
): { payerAddress: string; authNonce: string } | null => {
  const inner = paymentPayload.payload as Record<string, unknown> | undefined;
  if (!inner || typeof inner !== "object") return null;
  const auth = inner.authorization as Record<string, unknown> | undefined;
  if (!auth || typeof auth !== "object") return null;
  const from = typeof auth.from === "string" ? auth.from.trim() : "";
  const nonce = typeof auth.nonce === "string" ? auth.nonce.trim() : "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(from) || !nonce || nonce.length > 130) return null;
  try {
    return {
      payerAddress: getAddress(from as Address).toLowerCase(),
      authNonce: nonce.toLowerCase(),
    };
  } catch {
    return null;
  }
};

export const decodeIncomingX402Header = (rawHeader: string): PaymentPayload | null => {
  try {
    const decodedJson = safeBase64Decode(rawHeader.trim());
    const parsed = JSON.parse(decodedJson);
    const validated = PaymentPayloadSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
};

export type ExecutePaidPreflightResult = {
  status: number;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

export const executePaidPreflightFlow = async (input: {
  resourceUrl: string;
  rawBody: unknown;
  paymentHeader: string | null;
  db?: PrismaClient;
  env?: Record<string, string | undefined>;
  facilitator?: PreflightFacilitatorAdapter | null;
  bypassSupportedCache?: boolean;
  feedLoader?: () => Promise<{
    artifact: GhostRouteFeedArtifact;
    byUrl: Map<string, GhostRouteFeedEntry[]>;
  }>;
  allowDevSigningKey?: boolean;
  maxMonthlySlots?: number;
  now?: Date;
}): Promise<ExecutePaidPreflightResult> => {
  const db = input.db ?? defaultPrisma;
  const now = input.now ?? new Date();
  const maxSlots = Math.max(1, Math.min(input.maxMonthlySlots ?? DEFAULT_MONTHLY_MAX_QUOTA_SLOTS, 950));

  // 1. Verify hard commercial + facilitator zero-bill gates BEFORE soliciting or settling payment
  const gate = await checkCommercialPreflightGates({
    env: input.env,
    facilitator: input.facilitator,
    bypassSupportedCache: input.bypassSupportedCache,
  });
  if (!gate.ok) {
    return {
      status: 503,
      headers: { "cache-control": "no-store" },
      body: {
        ok: false,
        code: 503,
        errorCode: gate.errorCode,
        error: gate.reason,
      },
    };
  }

  // 2. Validate downstream challenge input BEFORE soliciting payment
  const normalizedChallenge = normalizeChallengeRequestInput(input.rawBody);
  if (!normalizedChallenge) {
    return {
      status: 400,
      headers: { "cache-control": "no-store" },
      body: {
        ok: false,
        code: 400,
        errorCode: "INVALID_CHALLENGE_INPUT",
        error: "Request must include a valid HTTPS resource, payTo address, chainId, asset, and positive atomic amount.",
      },
    };
  }

  const requestDigest = hashCanonicalJsonPayload(normalizedChallenge);
  const ghostRequirements = buildGhostPreflightPaymentRequirements(input.resourceUrl);
  const billingMonth = resolveCurrentBillingMonthUtc(now);

  // Ensure quota window row exists
  await db.x402PreflightQuotaWindow.upsert({
    where: { billingMonth },
    create: { billingMonth, maxSlots },
    update: {},
  });

  const paymentRequiredHeaders = (reason?: string): ExecutePaidPreflightResult => {
    const v1Body = {
      x402Version: 1,
      error: reason ?? "X-PAYMENT header is required",
      accepts: [ghostRequirements],
    };
    const v2HeaderPayload = safeBase64Encode(
      JSON.stringify({
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: "eip155:8453",
            amount: ghostRequirements.maxAmountRequired,
            asset: ghostRequirements.asset,
            payTo: ghostRequirements.payTo,
            maxTimeoutSeconds: ghostRequirements.maxTimeoutSeconds,
          },
        ],
      }),
    );
    return {
      status: 402,
      headers: {
        "cache-control": "no-store",
        "payment-required": v2HeaderPayload,
      },
      body: v1Body,
    };
  };

  // 3. No payment header yet -> check remaining quota before soliciting a signature!
  if (!input.paymentHeader || !input.paymentHeader.trim()) {
    const windowState = await db.x402PreflightQuotaWindow.findUnique({ where: { billingMonth } });
    if (windowState && windowState.reservedSlots >= windowState.maxSlots) {
      return {
        status: 503,
        headers: { "cache-control": "no-store" },
        body: {
          ok: false,
          code: 503,
          errorCode: "MONTHLY_FREE_QUOTA_EXHAUSTED",
          error: "Monthly zero-bill preflight settlement quota reached. Use free GET /api/trust/feed.",
        },
      };
    }
    return paymentRequiredHeaders();
  }

  // 4. Decode payment header & extract unique (payer, authNonce)
  const paymentPayload = decodeIncomingX402Header(input.paymentHeader);
  if (!paymentPayload) {
    return paymentRequiredHeaders("invalid_payment_header");
  }
  const authId = extractEvmAuthorizationIdentity(paymentPayload);
  if (!authId) {
    return paymentRequiredHeaders("missing_evm_authorization_identity");
  }

  const chainId = BASE_MAINNET_CHAIN_ID;
  const assetAddress = BASE_USDC_ADDRESS;
  const paymentHeaderHash = `0x${createHash("sha256").update(input.paymentHeader.trim()).digest("hex")}`;

  // 5. Idempotency & crash-recovery lookup BEFORE reserving a new quota slot
  const existingPurchase = await db.x402PreflightPurchase.findUnique({
    where: {
      chainId_assetAddress_payerAddress_authNonce: {
        chainId,
        assetAddress,
        payerAddress: authId.payerAddress,
        authNonce: authId.authNonce,
      },
    },
  });

  if (existingPurchase) {
    if (existingPurchase.requestDigest !== requestDigest) {
      return {
        status: 409,
        headers: { "cache-control": "no-store" },
        body: {
          ok: false,
          code: 409,
          errorCode: "IDEMPOTENCY_BODY_MISMATCH",
          error: "Payment authorization nonce is already bound to a different challenge digest.",
          purchaseId: existingPurchase.purchaseId,
        },
      };
    }

    if (
      existingPurchase.state === "SETTLED" &&
      existingPurchase.verdictPayload &&
      existingPurchase.verdictSignature &&
      existingPurchase.verdictHash
    ) {
      return {
        status: 200,
        headers: {
          "cache-control": "no-store",
          "x-payment-response": safeBase64Encode(
            JSON.stringify({
              success: true,
              transaction: existingPurchase.settlementTxHash ?? "",
              network: "base",
              payer: existingPurchase.payerAddress,
            }),
          ),
        },
        body: {
          ok: true,
          replayed: true,
          purchaseId: existingPurchase.purchaseId,
          verdict: existingPurchase.verdictPayload,
          verification: {
            hashAlgorithm: "keccak256",
            signatureScheme: "eip191",
            artifactHash: existingPurchase.verdictHash,
            signature: existingPurchase.verdictSignature,
          },
        },
      };
    }
  }

  // 6. Verify signature via facilitator (free call) when creating a new purchase
  if (!existingPurchase) {
    const verifyRes = await gate.facilitator.verify(paymentPayload, ghostRequirements);
    if (!verifyRes.isValid) {
      return paymentRequiredHeaders(verifyRes.invalidReason ?? "invalid_payment");
    }
  }

  // 7. Prepare deterministic signed verdict from static snapshot (ZERO outbound probing)
  const signingIdentity = resolveGhostFeedSigningIdentity({
    allowDevFallback: input.allowDevSigningKey ?? false,
  });
  const loadedFeed = input.feedLoader ? await input.feedLoader() : await loadStaticRouteFeedArtifact();
  const purchaseId = existingPurchase?.purchaseId ?? `pf_${randomUUID().replace(/-/g, "")}`;

  let verdictPayload: GhostPreflightVerdictPayload;
  let verdictHash: string;
  let verdictSignature: string;

  if (
    existingPurchase?.verdictPayload &&
    existingPurchase.verdictSignature &&
    existingPurchase.verdictHash
  ) {
    verdictPayload = existingPurchase.verdictPayload as unknown as GhostPreflightVerdictPayload;
    verdictHash = existingPurchase.verdictHash;
    verdictSignature = existingPurchase.verdictSignature;
  } else {
    verdictPayload = evaluateChallengeAgainstStaticFeed({
      artifact: loadedFeed.artifact,
      byUrl: loadedFeed.byUrl,
      challenge: normalizedChallenge,
      purchaseId,
      issuerAddress: signingIdentity.issuerAddress,
      keyId: signingIdentity.keyId,
      nowMs: now.getTime(),
    });
    const signed = await signCanonicalPayload({
      payload: verdictPayload as unknown as Record<string, unknown>,
      privateKey: signingIdentity.privateKey,
    });
    verdictHash = signed.artifactHash;
    verdictSignature = signed.signature;
  }

  // 8. Reserve atomic quota slot + persist RESERVED record BEFORE calling facilitator.settle()
  let activePurchase = existingPurchase;
  if (!activePurchase) {
    const reservedRows = await db.$queryRaw<Array<{ reservedSlots: number }>>(Prisma.sql`
      UPDATE "X402PreflightQuotaWindow"
      SET "reservedSlots" = "reservedSlots" + 1,
          "updatedAt" = NOW()
      WHERE "billingMonth" = ${billingMonth}
        AND "reservedSlots" < "maxSlots"
      RETURNING "reservedSlots"
    `);

    if (!reservedRows || reservedRows.length === 0) {
      return {
        status: 503,
        headers: { "cache-control": "no-store" },
        body: {
          ok: false,
          code: 503,
          errorCode: "MONTHLY_FREE_QUOTA_EXHAUSTED",
          error: "Monthly zero-bill preflight settlement quota reached.",
        },
      };
    }

    const quotaSlot = reservedRows[0].reservedSlots;
    try {
      activePurchase = await db.x402PreflightPurchase.create({
        data: {
          purchaseId,
          billingMonth,
          quotaSlot,
          state: "RESERVED",
          chainId,
          assetAddress,
          payerAddress: authId.payerAddress,
          authNonce: authId.authNonce,
          requestDigest,
          snapshotSequence: loadedFeed.artifact.payload.sequence,
          paymentHeaderHash,
          verdictPayload: verdictPayload as unknown as Prisma.InputJsonValue,
          verdictSignature,
          verdictHash,
        },
      });
    } catch (err) {
      // Release slot if concurrent duplicate insert collided on unique (payer, authNonce)
      await db.$executeRaw(Prisma.sql`
        UPDATE "X402PreflightQuotaWindow"
        SET "reservedSlots" = GREATEST(0, "reservedSlots" - 1),
            "updatedAt" = NOW()
        WHERE "billingMonth" = ${billingMonth}
      `);
      throw err;
    }
  }

  // 9. Settle via facilitator (resuming same slot on retry after crash/timeout)
  try {
    const settleRes = await gate.facilitator.settle(paymentPayload, ghostRequirements);
    if (!settleRes.success) {
      // If this was a retry of an AMBIGUOUS purchase where nonce was ALREADY consumed on-chain, reconcile via verify/tx
      if (existingPurchase && existingPurchase.state === "AMBIGUOUS" && existingPurchase.settlementTxHash) {
        await db.x402PreflightPurchase.update({
          where: { id: activePurchase.id },
          data: { state: "SETTLED" },
        });
      } else {
        // Definitive facilitator non-settlement rejection: release slot only when not previously ambiguous
        if (!existingPurchase || existingPurchase.state !== "AMBIGUOUS") {
          await db.$transaction([
            db.x402PreflightPurchase.update({
              where: { id: activePurchase.id },
              data: {
                state: "FAILED",
                lastError: settleRes.errorReason ?? "facilitator_rejected_settle",
              },
            }),
            db.$executeRaw(Prisma.sql`
              UPDATE "X402PreflightQuotaWindow"
              SET "reservedSlots" = GREATEST(0, "reservedSlots" - 1),
                  "updatedAt" = NOW()
              WHERE "billingMonth" = ${activePurchase.billingMonth}
            `),
          ]);
          return paymentRequiredHeaders(settleRes.errorReason ?? "settlement_rejected");
        }
        return {
          status: 503,
          headers: { "cache-control": "no-store", "retry-after": "5" },
          body: {
            ok: false,
            code: 503,
            errorCode: "SETTLEMENT_RECONCILIATION_PENDING",
            error: "Previous settlement attempt had an ambiguous outcome and remains reserved pending reconciliation.",
            purchaseId: activePurchase.purchaseId,
          },
        };
      }
    } else {
      const wasAlreadyAmbiguous = existingPurchase?.state === "AMBIGUOUS";
      await db.$transaction([
        db.x402PreflightPurchase.update({
          where: { id: activePurchase.id },
          data: {
            state: "SETTLED",
            settlementTxHash: settleRes.transaction ?? null,
            lastError: null,
          },
        }),
        db.$executeRaw(Prisma.sql`
          UPDATE "X402PreflightQuotaWindow"
          SET "settledSlots" = "settledSlots" + 1,
              "ambiguousSlots" = GREATEST(0, "ambiguousSlots" - ${wasAlreadyAmbiguous ? 1 : 0}),
              "updatedAt" = NOW()
          WHERE "billingMonth" = ${activePurchase.billingMonth}
        `),
      ]);

      return {
        status: 200,
        headers: {
          "cache-control": "no-store",
          "x-payment-response": safeBase64Encode(
            JSON.stringify({
              success: true,
              transaction: settleRes.transaction ?? "",
              network: "base",
              payer: settleRes.payer ?? activePurchase.payerAddress,
            }),
          ),
        },
        body: {
          ok: true,
          replayed: Boolean(existingPurchase),
          purchaseId: activePurchase.purchaseId,
          verdict: verdictPayload,
          verification: {
            hashAlgorithm: "keccak256",
            signatureScheme: "eip191",
            artifactHash: verdictHash,
            signature: verdictSignature,
          },
        },
      };
    }
  } catch (error) {
    // Crash / timeout during settle(): retain reserved slot permanently in AMBIGUOUS state until reconciled
    const message = error instanceof Error ? error.message : String(error);
    const wasAmbiguous = existingPurchase?.state === "AMBIGUOUS";
    await db.$transaction([
      db.x402PreflightPurchase.update({
        where: { id: activePurchase.id },
        data: {
          state: "AMBIGUOUS",
          lastError: message.slice(0, 500),
        },
      }),
      ...(wasAmbiguous
        ? []
        : [
            db.$executeRaw(Prisma.sql`
              UPDATE "X402PreflightQuotaWindow"
              SET "ambiguousSlots" = "ambiguousSlots" + 1,
                  "updatedAt" = NOW()
              WHERE "billingMonth" = ${activePurchase.billingMonth}
            `),
          ]),
    ]);

    return {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "3" },
      body: {
        ok: false,
        code: 503,
        errorCode: "SETTLEMENT_AMBIGUOUS_RETRYABLE",
        error: "Facilitator settlement timed out; retry the identical request with the same payment header to recover your verdict.",
        purchaseId: activePurchase.purchaseId,
      },
    };
  }

  // Fallback return if reconciled from existingPurchase.settlementTxHash
  return {
    status: 200,
    headers: { "cache-control": "no-store" },
    body: {
      ok: true,
      replayed: true,
      purchaseId: activePurchase.purchaseId,
      verdict: verdictPayload,
      verification: {
        hashAlgorithm: "keccak256",
        signatureScheme: "eip191",
        artifactHash: verdictHash,
        signature: verdictSignature,
      },
    },
  };
};
