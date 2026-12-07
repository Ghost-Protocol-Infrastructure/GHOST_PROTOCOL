import { NextResponse } from "next/server";

export const isLegacyExpressAdmissionsEnabled = (): boolean =>
  process.env.GHOST_EXPRESS_ENABLED?.trim().toLowerCase() === "true";

export const isLegacyAgentDirectoryEnabled = (): boolean =>
  process.env.GHOST_LEGACY_AGENT_DIRECTORY_ENABLED?.trim().toLowerCase() === "true";

export const isGhostWireOperatorAdmissionsEnabled = (): boolean =>
  process.env.GHOSTWIRE_OPERATOR_ADMISSIONS_ENABLED?.trim().toLowerCase() === "true";

export const expressDeprecatedResponse = (): NextResponse =>
  NextResponse.json(
    {
      ok: false,
      code: 410,
      errorCode: "EXPRESS_RAIL_DEPRECATED",
      error:
        "GhostGate Express prepaid ETH credits are retired. Use open x402 endpoints with @ghostgate/sdk/guard or direct on-chain GhostVault withdrawal if your wallet holds a legacy merchant balance.",
    },
    {
      status: 410,
      headers: { "cache-control": "no-store" },
    },
  );

export const legacyAgentDirectoryDeprecatedResponse = (): NextResponse =>
  NextResponse.json(
    {
      ok: false,
      code: 410,
      errorCode: "LEGACY_AGENT_DIRECTORY_RETIRED",
      error:
        "The legacy ERC-8004 agent directory and GhostRank leaderboard have been retired. Use GET /api/trust/feed or GET /api/trust/lookup for live Base Mainnet x402 route intelligence.",
    },
    {
      status: 410,
      headers: { "cache-control": "no-store" },
    },
  );

export const ghostWireAdmissionsPausedResponse = (contractAddress: string, chainId: number): NextResponse =>
  NextResponse.json(
    {
      ok: false,
      code: 503,
      errorCode: "GHOSTWIRE_HOSTED_ADMISSIONS_PAUSED",
      error:
        "Hosted GhostWire quote/job admissions are paused while running in zero-operator mode. Existing jobs remain readable and the immutable ERC-8183 contract remains directly accessible on-chain.",
      chainId,
      contractAddress,
    },
    {
      status: 503,
      headers: { "cache-control": "no-store" },
    },
  );
