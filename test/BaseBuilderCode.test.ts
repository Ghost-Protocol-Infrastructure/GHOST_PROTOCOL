import assert from "node:assert/strict";
import test from "node:test";
import { decodeFunctionData, encodeFunctionData, erc20Abi, type Hex } from "viem";
import {
  appendBaseBuilderCodeSuffix,
  DEFAULT_BASE_BUILDER_CODE,
  DEFAULT_BASE_BUILDER_CODE_DATA_SUFFIX,
  encodeBaseBuilderCodeDataSuffix,
  hasErc8021Suffix,
} from "../lib/base-builder-code";
import { GHOSTWIRE_ERC8183_AGENTIC_COMMERCE_ABI } from "../lib/ghostwire-contract";
import {
  buildGhostWireApproveTxRequest,
  buildGhostWireCreateTxRequest,
  buildGhostWireFundTxRequest,
  buildGhostWireSetBudgetTxRequest,
} from "../lib/ghostwire-direct";

const EXPECTED_DASHBOARD_SUFFIX =
  "0x62635f6e7175336a7264690b0080218021802180218021802180218021" as const;

const SAMPLE_CONTRACT = "0xCA0c1834c5Ab5cb3778C36649cCBF76879780623" as const;
const SAMPLE_PROVIDER = "0x1111111111111111111111111111111111111111" as const;
const SAMPLE_EVALUATOR = "0x2222222222222222222222222222222222222222" as const;

test("DEFAULT_BASE_BUILDER_CODE matches Base Dashboard ERC-8021 dataSuffix", () => {
  assert.equal(DEFAULT_BASE_BUILDER_CODE, "bc_nqu3jrdi");
  assert.equal(DEFAULT_BASE_BUILDER_CODE_DATA_SUFFIX, EXPECTED_DASHBOARD_SUFFIX);
  assert.equal(encodeBaseBuilderCodeDataSuffix("bc_nqu3jrdi"), EXPECTED_DASHBOARD_SUFFIX);
});

test("appendBaseBuilderCodeSuffix matches ERC-8021, is idempotent, and gates by Base chainId", () => {
  const raw = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [SAMPLE_CONTRACT, 1_000_000n],
  });

  const suffixedMainnet = appendBaseBuilderCodeSuffix(raw, { chainId: 8453 });
  assert.equal(hasErc8021Suffix(suffixedMainnet), true);
  assert.equal(suffixedMainnet.endsWith(EXPECTED_DASHBOARD_SUFFIX.slice(2)), true);

  const suffixedTwice = appendBaseBuilderCodeSuffix(suffixedMainnet, { chainId: 8453 });
  assert.equal(suffixedTwice, suffixedMainnet);

  const suffixedSepolia = appendBaseBuilderCodeSuffix(raw, { chainId: 84532 });
  assert.equal(suffixedSepolia, suffixedMainnet);

  const nonBase = appendBaseBuilderCodeSuffix(raw, { chainId: 1 });
  assert.equal(nonBase, raw);
});

test("encodeBaseBuilderCodeDataSuffix rejects empty or comma-containing codes", () => {
  assert.throws(() => encodeBaseBuilderCodeDataSuffix(""));
  assert.throws(() => encodeBaseBuilderCodeDataSuffix("   "));
  assert.throws(() => encodeBaseBuilderCodeDataSuffix("bc_one,bc_two"));
});

test("GhostWire direct tx builders append bc_nqu3jrdi while remaining ABI-decodable", () => {
  const prevMainnet = process.env.GHOSTWIRE_ACP_MAINNET_ADDRESS;
  process.env.GHOSTWIRE_ACP_MAINNET_ADDRESS = SAMPLE_CONTRACT;

  try {
    const approve = buildGhostWireApproveTxRequest({
      chainId: 8453,
      spender: SAMPLE_CONTRACT,
      amount: 1_000_000n,
    });
    const create = buildGhostWireCreateTxRequest({
      chainId: 8453,
      providerAddress: SAMPLE_PROVIDER,
      evaluatorAddress: SAMPLE_EVALUATOR,
      jobExpiresAt: new Date("2026-12-20T00:00:00Z"),
      description: "https://merchant.example.com/deliverable",
    });
    const setBudget = buildGhostWireSetBudgetTxRequest({
      chainId: 8453,
      contractJobId: "7",
      budgetAmount: 1_000_000n,
    });
    const fund = buildGhostWireFundTxRequest({
      chainId: 8453,
      contractJobId: "7",
      budgetAmount: 1_000_000n,
    });

    const suffixTail = EXPECTED_DASHBOARD_SUFFIX.slice(2);
    for (const tx of [approve, create, setBudget, fund]) {
      assert.equal(tx.data.endsWith(suffixTail), true);
    }

    assert.equal(
      decodeFunctionData({ abi: erc20Abi, data: approve.data }).functionName,
      "approve",
    );
    const decodedCreate = decodeFunctionData({
      abi: GHOSTWIRE_ERC8183_AGENTIC_COMMERCE_ABI,
      data: create.data,
    });
    assert.equal(decodedCreate.functionName, "createJob");
    assert.equal(decodedCreate.args[3], "https://merchant.example.com/deliverable");
    assert.equal(
      decodeFunctionData({ abi: GHOSTWIRE_ERC8183_AGENTIC_COMMERCE_ABI, data: setBudget.data })
        .functionName,
      "setBudget",
    );
    assert.equal(
      decodeFunctionData({ abi: GHOSTWIRE_ERC8183_AGENTIC_COMMERCE_ABI, data: fund.data })
        .functionName,
      "fund",
    );
  } finally {
    if (prevMainnet === undefined) {
      delete process.env.GHOSTWIRE_ACP_MAINNET_ADDRESS;
    } else {
      process.env.GHOSTWIRE_ACP_MAINNET_ADDRESS = prevMainnet;
    }
  }
});

test("hasErc8021Suffix is case-insensitive", () => {
  assert.equal(hasErc8021Suffix(EXPECTED_DASHBOARD_SUFFIX.toUpperCase() as Hex), true);
  assert.equal(hasErc8021Suffix("0xdeadbeef"), false);
});
