import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeFunctionData,
  encodeErrorResult,
  encodeFunctionResult,
  multicall3Abi,
  type Address,
  type Hex,
} from "viem";
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";

process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/polyswap_migration_test";
process.env.ENVIRONMENT = "local";
process.env.RPC_URL = "http://127.0.0.1:1";

const { readOrdersTradeability } = await import("@/backend/rpc/composableCow");
const { applyTradeability } = await import("@/backend/listener/cron/orderHealthCheck");
const { extractRevertData } = await import("@/backend/listener/orderHealth/revertClassifier");
const { orderRepository } = await import("@/backend/db/orderRepository");

const OWNER: Address = "0x1111111111111111111111111111111111111111";
const order = (n: number) => ({
  owner: OWNER,
  params: { handler: OWNER, salt: `0x${n.toString(16).padStart(64, "0")}`, staticInput: "0x1234" },
});

const NOT_YET: Hex = encodeErrorResult({
  abi: [{ type: "error", name: "PollTryNextBlock", inputs: [{ name: "reason", type: "string" }] }],
  errorName: "PollTryNextBlock",
  args: ["condition not met"],
});

type Aggregate3Call = { target: Address; callData: Hex; allowFailure: boolean };
type Aggregate3Result = { success: boolean; returnData: Hex };

/**
 * Answers the RPC's `eth_call` to Multicall3's `aggregate3` with real ABI-encoded results, so
 * viem's whole request, decoding and error mapping run. Throwing fails the HTTP request.
 */
function stubAggregate3(
  t: test.TestContext,
  answer: (calls: readonly Aggregate3Call[], request: number) => Aggregate3Result[]
) {
  let request = 0;
  return t.mock.method(globalThis, "fetch", (async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    assert.equal(method, "eth_call");
    const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data });
    assert.equal(functionName, "aggregate3");
    const result = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: answer(args[0] as readonly Aggregate3Call[], request++),
    });
    return Response.json({ jsonrpc: "2.0", id, result });
  }) as typeof fetch);
}

// `getTradeableOrderWithSignature` returns (GPv2Order.Data, bytes): any well-formed encoding.
const TRADEABLE: Hex = `0x${"00".repeat(32 * 14)}${"0".repeat(62)}01c0${"00".repeat(32)}`;

test("one order's revert is reported for that order only, in a single request", async (t) => {
  const rpc = stubAggregate3(t, (calls) =>
    calls.map((_, i) =>
      i === 1 ? { success: false, returnData: NOT_YET } : { success: true, returnData: TRADEABLE }
    )
  );

  const results = await readOrdersTradeability([order(1), order(2), order(3)]);

  assert.equal(rpc.mock.callCount(), 1);
  assert.deepEqual(
    results.map((r) => r.status),
    ["success", "failure", "success"]
  );
  const failure = results[1];
  assert.equal(failure?.status === "failure" && extractRevertData(failure.error), NOT_YET);
});

test("a failed request only fails the orders of its own batch", async (t) => {
  const rpc = stubAggregate3(t, (calls, request) => {
    if (request === 0) throw new Error("rpc timeout");
    return calls.map(() => ({ success: true, returnData: TRADEABLE }));
  });

  const results = await readOrdersTradeability(Array.from({ length: 51 }, (_, i) => order(i)));

  assert.equal(rpc.mock.callCount(), 2);
  assert.equal(results.length, 51);
  assert.ok(results.slice(0, 50).every((r) => r.status === "failure"));
  assert.equal(results[50]?.status, "success");
  // A transport error carries no revert data, so it is never classified as a revert.
  const failure = results[0];
  assert.equal(failure?.status === "failure" && extractRevertData(failure.error), undefined);
});

const liveOrder = { id: 7, owner: OWNER, gate_opened_at: null } as unknown as PolyswapOrderRow;

test("a batched revert is recorded on its order", async (t) => {
  stubAggregate3(t, () => [{ success: false, returnData: NOT_YET }]);
  const setError = t.mock.method(orderRepository, "setOrderError", async () => undefined);
  t.mock.method(console, "debug", () => undefined);

  const [result] = await readOrdersTradeability([order(1)]);
  await applyTradeability(liveOrder, result!);

  assert.equal(setError.mock.callCount(), 1);
  assert.equal(setError.mock.calls[0]?.arguments[1], "PollTryNextBlock");
});

test("a revert without data is retried next pass instead of being recorded", async (t) => {
  stubAggregate3(t, () => [{ success: false, returnData: "0x" }]);
  const setError = t.mock.method(orderRepository, "setOrderError", async () => undefined);
  const logged = t.mock.method(console, "error", () => undefined);

  const [result] = await readOrdersTradeability([order(1)]);
  await applyTradeability(liveOrder, result!);

  assert.equal(setError.mock.callCount(), 0);
  assert.equal(logged.mock.callCount(), 1);
});

const ADDRESS = "0x1111111111111111111111111111111111111111";

const storedOrder = {
  id: 1,
  owner: ADDRESS,
  owner_type: "safe",
  account: ADDRESS,
  receiver: ADDRESS,
  poller_schedule_id: null,
  handler: ADDRESS,
  salt: `0x${"11".repeat(32)}`,
  sell_token: ADDRESS,
  buy_token: ADDRESS,
  sell_amount: "1",
  min_buy_amount: "1",
  start_time: new Date(1_000),
  end_time: new Date(Date.now() + 86_400_000),
  polymarket_order_hash: null,
  app_data: null,
  polymarket_maker_amount: null,
  explicit_deadline: true,
  market_id: null,
  sentinel_id: null,
  gate_opened_at: null,
} as unknown as PolyswapOrderRow;

test("a database failure after a tradeable read is not reported as an unrecognised revert", async (t) => {
  t.mock.method(orderRepository, "clearOrderError", async () => {
    throw new Error("db down");
  });

  await assert.rejects(applyTradeability(storedOrder, { status: "success" }), /db down/);
});
