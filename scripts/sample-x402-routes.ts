import { prisma } from "../lib/db";
import { runX402RouteSamplerBatch } from "../lib/x402-route-sampler";

const allowDevKey = process.argv.includes("--allow-dev-key");

runX402RouteSamplerBatch({ allowDevSigningKey: allowDevKey })
  .then((summary) => {
    console.log(JSON.stringify({ ok: true, ...summary }, null, 2));
  })
  .catch((error) => {
    console.error("sample-x402-routes failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
