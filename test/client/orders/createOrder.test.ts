import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, erc20Abi, maxUint256, type Address, type Hex } from "viem";
import {
  buildCowShedCalls,
  buildSafeCalls,
  computeMinBuyAmount,
  deadlineFromExpiry,
  resumeCowShedCalls,
  toWei,
} from "@/client/orders/createOrder";
import { toTxCall } from "@/client/tx";
import { COMPOSABLE_COW_POLLER } from "@/shared/cowShed";

const tx = (to: string, value = "0") => ({ to: to as Address, data: "0x01" as Hex, value });

test("toTxCall converts the decimal value and treats an empty one as zero", () => {
  assert.deepEqual(toTxCall(tx("0xa", "12")), { to: "0xa", data: "0x01", value: 12n });
  assert.equal(toTxCall(tx("0xa", "")).value, 0n);
});

test("toWei keeps six decimals of precision before scaling", () => {
  assert.equal(toWei("1.5", 18), "1500000000000000000");
  assert.equal(toWei("1.23456789", 18), "1234568000000000000");
  assert.equal(toWei("0", 18), "0");
  assert.equal(toWei("abc", 18), "0");
});

test("computeMinBuyAmount uses 1 wei for auto or unusable estimates", () => {
  assert.equal(computeMinBuyAmount("auto", 10, 18), "1");
  assert.equal(computeMinBuyAmount(1, 0, 18), "1");
  assert.equal(computeMinBuyAmount(1, Number.NaN, 18), "1");
  assert.equal(computeMinBuyAmount(100, 10, 18), "1");
});

test("computeMinBuyAmount applies the slippage to the estimate", () => {
  assert.equal(computeMinBuyAmount(1, 1.5, 6), "1485000");
  assert.equal(computeMinBuyAmount(0.5, 100, 18), "99500000000000000000");
});

test("computeMinBuyAmount never rounds a positive floor down to zero", () => {
  assert.equal(computeMinBuyAmount(1, 1e-9, 18), "1");
  assert.equal(computeMinBuyAmount(1, 0.4, 0), "1");
});

test("deadlineFromExpiry sends a deadline only for fixed durations", () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(deadlineFromExpiry("7d", now), "2026-01-08T00:00:00.000Z");
  assert.equal(deadlineFromExpiry("30d", now), "2026-01-31T00:00:00.000Z");
  assert.equal(deadlineFromExpiry("until-resolution", now), undefined);
});

const order = {
  sellAmount: "100",
  tx: tx("0xcreate"),
  batchTx: [tx("0xapprove"), tx("0xcreate")],
};

test("buildSafeCalls skips the approve when the allowance covers the sell amount", () => {
  assert.deepEqual(
    buildSafeCalls(order, 100n).map((c) => c.to),
    ["0xcreate"]
  );
});

test("buildSafeCalls keeps the approve when the allowance is short", () => {
  assert.deepEqual(
    buildSafeCalls(order, 99n).map((c) => c.to),
    ["0xapprove", "0xcreate"]
  );
});

test("buildSafeCalls runs the fallback handler setup first", () => {
  assert.deepEqual(
    buildSafeCalls({ ...order, fallbackSetupTx: tx("0xfallback") }, 100n).map((c) => c.to),
    ["0xfallback", "0xcreate"]
  );
});

const cowShedOrder = { approvalTx: tx("0xapprove"), setupTx: tx("0xsetup"), shedDeployed: true };

test("buildCowShedCalls approves the poller first when the wallet's allowance is short", () => {
  assert.deepEqual(
    buildCowShedCalls(cowShedOrder, "USDC").map((c) => [c.to, c.label]),
    [
      ["0xapprove", "Approve USDC"],
      ["0xsetup", "Create the swap"],
    ]
  );
});

test("buildCowShedCalls sends only the setup once the poller is approved", () => {
  assert.deepEqual(
    buildCowShedCalls({ ...cowShedOrder, approvalTx: null, shedDeployed: false }, "USDC").map(
      (c) => c.label
    ),
    ["Set up your CoW Shed and create the swap"]
  );
});

test("resuming a CoW Shed draft uses the current allowance and preserves its original setup", () => {
  const token: Address = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
  const setup = toTxCall(cowShedOrder.setupTx);
  assert.deepEqual(resumeCowShedCalls(setup, token, "USDC", 10n, 10n), [setup]);

  const [approval, retriedSetup] = resumeCowShedCalls(setup, token, "USDC", 10n, 9n);
  assert.equal(approval?.to, token);
  assert.ok(approval?.data);
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: approval.data }), {
    functionName: "approve",
    args: [COMPOSABLE_COW_POLLER, maxUint256],
  });
  assert.equal(retriedSetup, setup);
});
