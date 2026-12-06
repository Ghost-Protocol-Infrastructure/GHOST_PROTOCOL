import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createPublicClient, formatEther, getAddress, http, parseAbi, type Address } from "viem";
import { base, baseSepolia } from "viem/chains";
import { GHOST_VAULT_ADDRESS } from "../lib/constants";
import { GHOSTWIRE_ERC8183_AGENTIC_COMMERCE_ABI } from "../lib/ghostwire-contract";
import { prisma } from "../lib/db";

const GHOST_VAULT_READ_ABI = parseAbi([
  "function creditPriceWei() view returns (uint256)",
  "function maxTVL() view returns (uint256)",
  "function totalCreditBacking() view returns (uint256)",
  "function totalMerchantLiability() view returns (uint256)",
  "function accruedFees() view returns (uint256)",
  "function owner() view returns (address)",
  "function treasury() view returns (address)",
  "function depositsPaused() view returns (bool)",
  "function allocationsPaused() view returns (bool)",
  "function merchantBalances(address merchant) view returns (uint256)",
]);

const baseMainnetRpc = process.env.BASE_RPC_URL?.trim() || "https://mainnet.base.org";
const baseSepoliaRpc = process.env.BASE_SEPOLIA_RPC_URL?.trim() || "https://sepolia.base.org";

const mainnetClient = createPublicClient({ chain: base, transport: http(baseMainnetRpc) });
const sepoliaClient = createPublicClient({ chain: baseSepolia, transport: http(baseSepoliaRpc) });

const statusNameFromCode = (code: number): string => {
  const names = ["OPEN", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"];
  return names[code] ?? `UNKNOWN(${code})`;
};

async function main() {
  const finalizedBlock = await mainnetClient.getBlock({ blockTag: "finalized" });
  const blockNumber = finalizedBlock.number;

  const [
    contractEthBalance,
    creditPriceWei,
    maxTVL,
    totalCreditBacking,
    totalMerchantLiability,
    accruedFees,
    vaultOwner,
    vaultTreasury,
    depositsPaused,
    allocationsPaused,
  ] = await Promise.all([
    mainnetClient.getBalance({ address: GHOST_VAULT_ADDRESS, blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "creditPriceWei", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "maxTVL", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "totalCreditBacking", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "totalMerchantLiability", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "accruedFees", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "owner", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "treasury", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "depositsPaused", blockNumber }),
    mainnetClient.readContract({ address: GHOST_VAULT_ADDRESS, abi: GHOST_VAULT_READ_ABI, functionName: "allocationsPaused", blockNumber }),
  ]);

  const [creditBalances, earnings, rollups, holds, openWireJobs, webhookOutbox] = await Promise.all([
    prisma.creditBalance.findMany({ orderBy: { credits: "desc" } }),
    prisma.merchantEarning.findMany(),
    prisma.merchantSettlementRollup.findMany(),
    prisma.fulfillmentHold.groupBy({ by: ["state"], _count: true }),
    prisma.wireJob.findMany({
      where: { contractState: { in: ["OPEN", "FUNDED", "SUBMITTED"] } },
      include: { workflow: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.wireWebhookOutbox.groupBy({ by: ["deliveryStatus"], _count: true }),
  ]);

  const distinctWallets = new Set<string>();
  for (const row of creditBalances) distinctWallets.add(getAddress(row.walletAddress as Address));
  for (const row of earnings) distinctWallets.add(getAddress(row.merchantOwnerAddress as Address));
  for (const row of rollups) distinctWallets.add(getAddress(row.merchantOwnerAddress as Address));

  const onchainMerchantBalances: Record<string, { wei: string; eth: string }> = {};
  for (const addr of distinctWallets) {
    const bal = await mainnetClient.readContract({
      address: GHOST_VAULT_ADDRESS,
      abi: GHOST_VAULT_READ_ABI,
      functionName: "merchantBalances",
      args: [addr as Address],
      blockNumber,
    });
    onchainMerchantBalances[addr.toLowerCase()] = { wei: bal.toString(), eth: formatEther(bal) };
  }

  // Group source MerchantEarning rows by merchant + status (single source of truth; rollups aggregate source rows)
  const merchantSummary: Record<
    string,
    {
      onchainClaimableWei: string;
      byStatus: Record<string, { count: number; grossWei: string; feeWei: string; netWei: string }>;
    }
  > = {};

  for (const e of earnings) {
    const key = e.merchantOwnerAddress.toLowerCase();
    if (!merchantSummary[key]) {
      merchantSummary[key] = {
        onchainClaimableWei: onchainMerchantBalances[key]?.wei ?? "0",
        byStatus: {},
      };
    }
    const bucket = merchantSummary[key].byStatus[e.status] ?? { count: 0, grossWei: "0", feeWei: "0", netWei: "0" };
    bucket.count += 1;
    bucket.grossWei = (BigInt(bucket.grossWei) + e.grossWei).toString();
    bucket.feeWei = (BigInt(bucket.feeWei) + e.feeWei).toString();
    bucket.netWei = (BigInt(bucket.netWei) + e.netWei).toString();
    merchantSummary[key].byStatus[e.status] = bucket;
  }

  const creditWalletsReport = creditBalances.map((c) => {
    const key = c.walletAddress.toLowerCase();
    const backingEquivalentWei = BigInt(c.credits) * creditPriceWei;
    return {
      walletAddress: key,
      credits: c.credits,
      heldCredits: c.heldCredits,
      prepaidBackingEquivalentWei: backingEquivalentWei.toString(),
      prepaidBackingEquivalentEth: formatEther(backingEquivalentWei),
      onchainMerchantClaimableWei: onchainMerchantBalances[key]?.wei ?? "0",
      note: "GhostVault deposits purchase non-refundable credits; only merchantBalances[addr] is withdrawable via withdraw().",
    };
  });

  const wireInspection = [];
  for (const job of openWireJobs) {
    const client = job.chainId === 84532 ? sepoliaClient : mainnetClient;
    let onchain: Record<string, unknown> | null = null;
    if (job.contractAddress && job.contractJobId && /^\d+$/.test(job.contractJobId)) {
      try {
        const res = await client.readContract({
          address: getAddress(job.contractAddress as Address),
          abi: GHOSTWIRE_ERC8183_AGENTIC_COMMERCE_ABI,
          functionName: "getJob",
          args: [BigInt(job.contractJobId)],
        });
        const nowSec = BigInt(Math.floor(Date.now() / 1000));
        onchain = {
          statusCode: Number(res.status),
          statusName: statusNameFromCode(Number(res.status)),
          budgetAtomic: res.budget.toString(),
          expiredAtSec: res.expiredAt.toString(),
          isPastExpiry: res.expiredAt > 0n && nowSec > res.expiredAt,
          client: res.client,
          provider: res.provider,
          evaluator: res.evaluator,
        };
      } catch (err) {
        onchain = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    wireInspection.push({
      jobId: job.jobId,
      chainId: job.chainId,
      dbContractState: job.contractState,
      dbPublicState: job.publicState,
      contractAddress: job.contractAddress,
      contractJobId: job.contractJobId,
      principalAmount: job.principalAmount.toString(),
      clientAddress: job.clientAddress,
      providerAddress: job.providerAddress,
      createdAt: job.createdAt.toISOString(),
      workflowReconcileStatus: job.workflow?.reconcileStatus ?? null,
      workflowManualReview: job.workflow?.manualReviewRequired ?? false,
      onchain,
    });
  }

  const unallocatedPoolWei = totalCreditBacking - (totalMerchantLiability + accruedFees);

  const report = {
    generatedAt: new Date().toISOString(),
    finalizedBaseBlock: {
      number: blockNumber.toString(),
      hash: finalizedBlock.hash,
      timestampIso: new Date(Number(finalizedBlock.timestamp) * 1000).toISOString(),
    },
    ghostVaultOnchain: {
      contractAddress: GHOST_VAULT_ADDRESS,
      ethBalanceWei: contractEthBalance.toString(),
      ethBalance: formatEther(contractEthBalance),
      creditPriceWei: creditPriceWei.toString(),
      maxTVLWei: maxTVL.toString(),
      totalCreditBackingWei: totalCreditBacking.toString(),
      totalMerchantLiabilityWei: totalMerchantLiability.toString(),
      accruedFeesWei: accruedFees.toString(),
      unallocatedCreditPoolWei: unallocatedPoolWei.toString(),
      unallocatedCreditPoolEth: formatEther(unallocatedPoolWei),
      owner: vaultOwner,
      treasury: vaultTreasury,
      depositsPaused,
      allocationsPaused,
    },
    dbReconciliation: {
      fulfillmentHoldsByState: holds,
      creditWalletsCount: creditBalances.length,
      positiveCreditWalletsCount: creditBalances.filter((c) => c.credits > 0 || c.heldCredits > 0).length,
      totalUnspentCredits: creditBalances.reduce((acc, c) => acc + c.credits, 0),
      totalHeldCredits: creditBalances.reduce((acc, c) => acc + c.heldCredits, 0),
      creditWallets: creditWalletsReport,
      merchantEarningsByMerchant: merchantSummary,
      rollupRowsCount: rollups.length,
    },
    ghostWireReconciliation: {
      nonTerminalDbJobsCount: openWireJobs.length,
      webhookOutboxByStatus: webhookOutbox,
      jobs: wireInspection,
    },
  };

  const outArg = process.argv.find((a) => a.startsWith("--out="))?.slice("--out=".length);
  if (outArg) {
    mkdirSync(dirname(outArg), { recursive: true });
    writeFileSync(outArg, JSON.stringify(report, null, 2), "utf8");
  }

  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((error) => {
    console.error("audit-legacy-cutover failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
