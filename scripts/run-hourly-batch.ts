import { spawnSync } from "node:child_process";
import { prisma } from "../lib/db";
import { runX402RouteSamplerBatch } from "../lib/x402-route-sampler";

const runNpmScript = (scriptName: string, extraArgs: string[] = []): boolean => {
  const cmd = process.platform === "win32" ? "cmd.exe" : "npm";
  const args =
    process.platform === "win32"
      ? ["/d", "/s", "/c", `npm run ${scriptName}${extraArgs.length ? ` -- ${extraArgs.join(" ")}` : ""}`]
      : ["run", scriptName, ...(extraArgs.length ? ["--", ...extraArgs] : [])];

  console.log(`[hourly-batch] Running npm script: ${scriptName}`);
  const res = spawnSync(cmd, args, { stdio: "inherit", env: process.env });
  if (res.status !== 0) {
    console.error(`[hourly-batch] Script ${scriptName} exited with code ${res.status}`);
    return false;
  }
  return true;
};

async function main() {
  const now = new Date();
  const utcHour = now.getUTCHours();
  const forceDaily = process.argv.includes("--force-daily");
  const enableFullErc8004Indexer = process.env.GHOST_ENABLE_FULL_ERC8004_INDEXER === "true";

  // 1. Primary mission: run x402 route sampler (probes outside DB, single short write window)
  const samplerSummary = await runX402RouteSamplerBatch({
    allowDevSigningKey: process.argv.includes("--allow-dev-key"),
    leaseOwner: `hourly-batch-${now.toISOString()}`,
  });
  console.log("[hourly-batch] Route sampler summary:", JSON.stringify(samplerSummary));

  await prisma.$disconnect();

  if (samplerSummary.skippedByLease) {
    console.log("[hourly-batch] Another batch holds the active lease; exiting cleanly.");
    return;
  }

  if (!enableFullErc8004Indexer) {
    console.log(
      "[hourly-batch] Raw ERC-8004 full-chain backfill is disabled by default (1.23M+ on-chain tokens would exceed free-tier Postgres storage). Only x402 route radar ran.",
    );
    return;
  }

  // 2. Every 6 hours: bounded ERC-8004 incremental index + metadata slice inside the same wake window
  if (utcHour % 6 === 0 || forceDaily) {
    runNpmScript("index:db:erc8004");
  }

  // 3. Once daily (03:17 UTC): Score V2 refresh + snapshot + 1-snapshot retention
  if (utcHour === 3 || forceDaily) {
    if (runNpmScript("score:v2:refresh") && runNpmScript("score:v2:snapshot")) {
      runNpmScript("db:retention:snapshots", [
        "--execute",
        "--keep-ready-snapshots=1",
        "--keep-non-ready-hours=24",
        "--max-delete-snapshots=3",
        "--vacuum=none",
      ]);
    }
  }
}

main()
  .catch((error) => {
    console.error("run-hourly-batch failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
