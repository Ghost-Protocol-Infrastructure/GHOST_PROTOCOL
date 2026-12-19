import { concat, toHex, type Hex } from "viem";

/**
 * Ghost Protocol's registered Base Builder Code (https://dashboard.base.org).
 * Appended to Base transaction calldata using ERC-8021 Schema 0 so indexers
 * attribute onchain activity without altering contract execution.
 */
export const DEFAULT_BASE_BUILDER_CODE = "bc_nqu3jrdi";

export const ERC8021_MARKER_HEX = "80218021802180218021802180218021" as const;
const ERC8021_SCHEMA_CANONICAL_REGISTRY = 0x00;
const BASE_CHAIN_IDS = new Set<number>([8453, 84532]);
const BUILDER_CODE_PATTERN = /^[\x21-\x2b\x2d-\x7e]+$/;

const normalizeBuilderCode = (raw: string | null | undefined): string | null => {
  const trimmed = raw?.trim();
  if (!trimmed || !BUILDER_CODE_PATTERN.test(trimmed)) return null;
  const byteLength = new TextEncoder().encode(trimmed).length;
  return byteLength >= 1 && byteLength <= 255 ? trimmed : null;
};

/**
 * Encodes one Base Builder Code into an ERC-8021 Schema 0 `dataSuffix` hex string:
 * `<ascii-code-bytes><uint8-length><0x00><16-byte-0x8021-marker>`.
 */
export const encodeBaseBuilderCodeDataSuffix = (code: string): Hex => {
  const normalized = normalizeBuilderCode(code);
  if (!normalized) {
    throw new Error(`Invalid ERC-8021 Base Builder Code: ${JSON.stringify(code)}`);
  }

  const codeBytes = new TextEncoder().encode(normalized);
  const codeHex = toHex(codeBytes).slice(2);
  const lengthHex = codeBytes.length.toString(16).padStart(2, "0");
  const schemaHex = ERC8021_SCHEMA_CANONICAL_REGISTRY.toString(16).padStart(2, "0");
  return `0x${codeHex}${lengthHex}${schemaHex}${ERC8021_MARKER_HEX}` as Hex;
};

export const DEFAULT_BASE_BUILDER_CODE_DATA_SUFFIX: Hex = encodeBaseBuilderCodeDataSuffix(
  DEFAULT_BASE_BUILDER_CODE,
);

export const resolveBaseBuilderCode = (): string =>
  normalizeBuilderCode(process.env.BASE_BUILDER_CODE ?? process.env.NEXT_PUBLIC_BASE_BUILDER_CODE) ??
  DEFAULT_BASE_BUILDER_CODE;

export const resolveBaseBuilderCodeDataSuffix = (): Hex =>
  encodeBaseBuilderCodeDataSuffix(resolveBaseBuilderCode());

export const hasErc8021Suffix = (data: Hex): boolean =>
  data.toLowerCase().endsWith(ERC8021_MARKER_HEX);

/**
 * Appends the ERC-8021 Base Builder Code suffix to transaction calldata.
 * When `chainId` is provided, only appends on Base Mainnet (8453) and Base Sepolia (84532).
 * Idempotent if `data` already terminates with an ERC-8021 marker.
 */
export const appendBaseBuilderCodeSuffix = (
  data: Hex,
  options?: {
    chainId?: number;
    builderCode?: string | null;
  },
): Hex => {
  if (options?.chainId !== undefined && !BASE_CHAIN_IDS.has(options.chainId)) {
    return data;
  }
  if (hasErc8021Suffix(data)) {
    return data;
  }

  const suffix =
    options?.builderCode !== undefined && options.builderCode !== null
      ? encodeBaseBuilderCodeDataSuffix(options.builderCode)
      : resolveBaseBuilderCodeDataSuffix();

  return concat([data, suffix]);
};
