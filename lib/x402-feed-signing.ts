import { privateKeyToAccount } from "viem/accounts";
import { getAddress, hexToBytes, keccak256, recoverMessageAddress, stringToHex, type Address } from "viem";

const DEV_EPHEMERAL_FALLBACK_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort((left, right) => left.localeCompare(right))
      .reduce<Record<string, unknown>>((acc, key) => {
        const nextValue = sortKeysDeep((value as Record<string, unknown>)[key]);
        if (nextValue !== undefined) {
          acc[key] = nextValue;
        }
        return acc;
      }, {});
  }
  return value;
};

export const canonicalizeJsonPayload = (payload: unknown): string =>
  JSON.stringify(sortKeysDeep(payload), (_k, current) => (typeof current === "bigint" ? current.toString() : current));

export const hashCanonicalJsonPayload = (payload: unknown): `0x${string}` =>
  keccak256(stringToHex(canonicalizeJsonPayload(payload)));

export type GhostSigningIdentity = {
  issuerAddress: string;
  keyId: string;
  privateKey: `0x${string}`;
  isDevFallback: boolean;
};

export const resolveGhostFeedSigningIdentity = (options?: {
  allowDevFallback?: boolean;
}): GhostSigningIdentity => {
  const rawKey = process.env.GHOST_TRUST_ISSUER_PRIVATE_KEY?.trim();
  const keyId = process.env.GHOST_TRUST_KEY_ID?.trim() || "ghost-trust-v1";

  if (rawKey && /^0x[a-fA-F0-9]{64}$/.test(rawKey)) {
    const privateKey = rawKey as `0x${string}`;
    const account = privateKeyToAccount(privateKey);
    const derived = account.address.toLowerCase();
    const configuredAddr = process.env.GHOST_TRUST_ISSUER_ADDRESS?.trim();
    if (configuredAddr) {
      const normAddr = getAddress(configuredAddr as Address).toLowerCase();
      if (normAddr !== derived) {
        throw new Error("GHOST_TRUST_ISSUER_ADDRESS does not match GHOST_TRUST_ISSUER_PRIVATE_KEY.");
      }
    }
    return {
      issuerAddress: derived,
      keyId,
      privateKey,
      isDevFallback: false,
    };
  }

  if (options?.allowDevFallback && process.env.NODE_ENV !== "production") {
    const account = privateKeyToAccount(DEV_EPHEMERAL_FALLBACK_KEY);
    return {
      issuerAddress: account.address.toLowerCase(),
      keyId: "ghost-dev-ephemeral-v1",
      privateKey: DEV_EPHEMERAL_FALLBACK_KEY,
      isDevFallback: true,
    };
  }

  throw new Error("GHOST_TRUST_ISSUER_PRIVATE_KEY is required to sign feed or verdict artifacts.");
};

export const signCanonicalPayload = async <TPayload extends Record<string, unknown>>(input: {
  payload: TPayload;
  privateKey: `0x${string}`;
}): Promise<{
  hashAlgorithm: "keccak256";
  signatureScheme: "eip191";
  artifactHash: `0x${string}`;
  signature: `0x${string}`;
}> => {
  const account = privateKeyToAccount(input.privateKey);
  const artifactHash = hashCanonicalJsonPayload(input.payload);
  const signature = await account.signMessage({
    message: { raw: hexToBytes(artifactHash) },
  });

  return {
    hashAlgorithm: "keccak256",
    signatureScheme: "eip191",
    artifactHash,
    signature,
  };
};

export const verifyCanonicalPayloadSignature = async (input: {
  payload: Record<string, unknown>;
  artifactHash?: string | null;
  signature: string;
  expectedIssuerAddress?: string | null;
  payloadIssuerAddress?: string | null;
}): Promise<boolean> => {
  if (!/^0x[a-fA-F0-9]{130}$/.test(input.signature.trim())) return false;
  const computedHash = hashCanonicalJsonPayload(input.payload);
  if (input.artifactHash && input.artifactHash.trim().toLowerCase() !== computedHash.toLowerCase()) {
    return false;
  }

  let recovered: string;
  try {
    recovered = (
      await recoverMessageAddress({
        message: { raw: hexToBytes(computedHash) },
        signature: input.signature.trim() as `0x${string}`,
      })
    ).toLowerCase();
  } catch {
    return false;
  }

  if (input.payloadIssuerAddress && recovered !== input.payloadIssuerAddress.trim().toLowerCase()) {
    return false;
  }

  if (input.expectedIssuerAddress) {
    try {
      const pinned = getAddress(input.expectedIssuerAddress.trim() as Address).toLowerCase();
      if (recovered !== pinned) return false;
    } catch {
      return false;
    }
  }

  return true;
};
