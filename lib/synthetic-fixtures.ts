import type { Prisma as PrismaTypes } from "@prisma/client";

const SYNTHETIC_AGENT_ID_PREFIX = "17739";
const SYNTHETIC_NAME_PATTERNS = [
  /^Regression Agent 17739\d+$/,
  /^Fulfillment Regression Agent 17739\d+$/,
];

export const isSyntheticFixtureAgent = (input: {
  agentId?: string | null;
  name?: string | null;
  endpointUrl?: string | null;
}): boolean => {
  const agentId = input.agentId?.trim() ?? "";
  const name = input.name?.trim() ?? "";
  const endpointUrl = input.endpointUrl?.trim().toLowerCase() ?? "";

  if (endpointUrl.startsWith("https://example.com/agent-17739")) {
    return true;
  }

  if (!agentId.startsWith(SYNTHETIC_AGENT_ID_PREFIX)) {
    return false;
  }

  return SYNTHETIC_NAME_PATTERNS.some((pattern) => pattern.test(name));
};

export const SYNTHETIC_SNAPSHOT_ROW_EXCLUSION: PrismaTypes.LeaderboardSnapshotRowWhereInput = {
  NOT: {
    AND: [
      { agentId: { startsWith: SYNTHETIC_AGENT_ID_PREFIX } },
      {
        OR: [
          { name: { startsWith: "Regression Agent 17739" } },
          { name: { startsWith: "Fulfillment Regression Agent 17739" } },
        ],
      },
    ],
  },
};

export const SYNTHETIC_AGENT_EXCLUSION: PrismaTypes.AgentWhereInput = {
  NOT: {
    AND: [
      { agentId: { startsWith: SYNTHETIC_AGENT_ID_PREFIX } },
      {
        OR: [
          { name: { startsWith: "Regression Agent 17739" } },
          { name: { startsWith: "Fulfillment Regression Agent 17739" } },
        ],
      },
    ],
  },
};

export const SYNTHETIC_GATEWAY_CONFIG_EXCLUSION: PrismaTypes.AgentGatewayConfigWhereInput = {
  NOT: {
    AND: [
      { agentId: { startsWith: SYNTHETIC_AGENT_ID_PREFIX } },
      { endpointUrl: { startsWith: "https://example.com/agent-17739" } },
    ],
  },
};
