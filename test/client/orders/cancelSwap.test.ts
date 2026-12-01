import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData } from "viem";
import composableCowAbi from "@/abi/composableCoW.json";
import { planCancel, removeOrderCalls } from "@/client/orders/cancelSwap";
import { COMPOSABLE_COW } from "@/shared/contracts";
import { cowShedAbi, cowShedAddress, shedRemoveOrderCalls } from "@/shared/cowShed";

const HASH = "0xabc0000000000000000000000000000000000000000000000000000000000001";

test("a live order is removed on-chain by its owner", () => {
  assert.deepEqual(planCancel({ status: "live", order_hash: HASH }), {
    kind: "remove_on_chain",
    orderHash: HASH,
  });
});

test("a draft cannot be cancelled until its creation transaction is confirmed", () => {
  assert.deepEqual(planCancel({ status: "draft", order_hash: HASH }), { kind: "confirming" });
});

test("a live order whose hash is not recorded yet is still confirming", () => {
  assert.deepEqual(planCancel({ status: "live", order_hash: null }), { kind: "confirming" });
});

test("an order that already settled is not cancelled again", () => {
  assert.deepEqual(planCancel({ status: "filled", order_hash: HASH }), {
    kind: "final",
    status: "filled",
  });
});

test("an order the server no longer has is reported as gone", () => {
  assert.deepEqual(planCancel(null), { kind: "gone" });
});

test("the removal is a single ComposableCoW.remove(orderHash) call", () => {
  const [call, ...rest] = removeOrderCalls(HASH);

  assert.equal(rest.length, 0);
  assert.equal(call?.to, COMPOSABLE_COW);
  assert.equal(call?.value, 0n);
  assert.ok(call?.data, "the call carries calldata");
  const decoded = decodeFunctionData({ abi: composableCowAbi, data: call.data });
  assert.equal(decoded.functionName, "remove");
  assert.deepEqual(decoded.args, [HASH]);
});

test("a CoW Shed order is removed by the EOA's shed, returning any pulled funds", () => {
  const account = "0x1111111111111111111111111111111111111111";
  const sellToken = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
  const [call, ...rest] = removeOrderCalls(HASH, { account, sellToken, refund: 5n });

  assert.equal(rest.length, 0);
  assert.equal(call?.to, cowShedAddress(account));
  assert.equal(call?.value, 0n);
  const { functionName, args } = decodeFunctionData({ abi: cowShedAbi, data: call?.data ?? "0x" });
  assert.equal(functionName, "trustedExecuteHooks");
  assert.deepEqual(args, [
    shedRemoveOrderCalls(HASH, { token: sellToken, to: account, amount: 5n }),
  ]);
});
