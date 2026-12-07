import { prisma } from "../lib/db";
import { runX402RouteSamplerBatch } from "../lib/x402-route-sampler";

async function main() {
  const now = new Date();
  const samplerSummary = await runX402RouteSamplerBatch({
    allowDevSigningKey: process.argv.includes("--allow-dev-key"),
    leaseOwner: `hourly-batch-${now.toISOString()}`,
  });
  console.log("[hourly-batch] Route sampler summary:", JSON.stringify(samplerSummary));
}

main()
  .catch((error) => {
    console.error("run-hourly-batch failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
