import type { Address } from "viem";
import { getAddress } from "viem";

const FALLBACK_PROTOCOL_TREASURY = "0x6D1F2814fC91971dB8b58A124eBfeB8bC7504c6f";
const FALLBACK_GHOST_PREFERRED_CHAIN_ID = 8453;
const SUPPORTED_GHOST_CHAIN_IDS = new Set<number>([8453, 84532]);

const resolvePreferredChainId = (rawChainId: string | undefined): number => {
  const trimmed = rawChainId?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return FALLBACK_GHOST_PREFERRED_CHAIN_ID;
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (!SUPPORTED_GHOST_CHAIN_IDS.has(parsed)) {
    return FALLBACK_GHOST_PREFERRED_CHAIN_ID;
  }

  return parsed;
};

const resolveAddress = (rawAddress: string | undefined, fallbackAddress: string): Address => {
  if (rawAddress) {
    try {
      return getAddress(rawAddress);
    } catch {
      // Fallback to known address when env var is malformed.
    }
  }

  return getAddress(fallbackAddress);
};

export const PROTOCOL_TREASURY_FALLBACK_ADDRESS: Address = resolveAddress(
  process.env.NEXT_PUBLIC_PROTOCOL_TREASURY,
  FALLBACK_PROTOCOL_TREASURY,
);

export const GHOST_PREFERRED_CHAIN_ID: number = resolvePreferredChainId(
  process.env.NEXT_PUBLIC_GHOST_PREFERRED_CHAIN_ID ?? process.env.GHOST_PREFERRED_CHAIN_ID,
);
