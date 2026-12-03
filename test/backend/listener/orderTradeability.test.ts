import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeFunctionData,
  encodeFunctionData,
  encodeErrorResult,
  encodeFunctionResult,
  multicall3Abi,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";

process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/polyswap_migration_test";
process.env.ENVIRONMENT = "local";
process.env.RPC_URL = "http://127.0.0.1:1";

const { readOrdersTradeability } = await import("@/backend/rpc/composableCow");
const { applyTradeability, runOrderHealthCheck, startOrderHealthCheck, stopOrderHealthCheck } =
  await import("@/backend/listener/cron/orderHealthCheck");
const { extractRevertData } = await import("@/backend/listener/orderHealth/revertClassifier");
const { orderRepository } = await import("@/backend/db/orderRepository");
const { sentinelRepository } = await import("@/backend/db/sentinelRepository");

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

const storedOrder = {
  id: 1,
  owner: OWNER,
  owner_type: "safe",
  account: OWNER,
  receiver: OWNER,
  poller_schedule_id: null,
  handler: OWNER,
  salt: `0x${"11".repeat(32)}`,
  sell_token: OWNER,
  buy_token: OWNER,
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

test("order health runs every minute and only reconciles overdue triggered swaps with CoW", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopOrderHealthCheck);
  const awaitingMatches = t.mock.method(
    sentinelRepository,
    "getSentinelsAwaitingMatch",
    async () => []
  );
  const liveOrders = t.mock.method(orderRepository, "getLiveOrders", async () => [
    { ...storedOrder, order_uid: "0x01", gate_opened_at: new Date(Date.now() - 180_000) },
    { ...storedOrder, order_uid: "0x02" },
  ]);
  const fetchStatus = t.mock.method(
    globalThis,
    "fetch",
    async (_input: RequestInfo | URL) => new Response(null, { status: 404 })
  );

  startOrderHealthCheck(new Date(0));
  for (let pass = 1; pass <= 4; pass++) {
    t.mock.timers.tick(60_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(liveOrders.mock.callCount(), pass);
    assert.equal(awaitingMatches.mock.callCount(), pass);
    const cowRequests = fetchStatus.mock.calls.filter(({ arguments: [input] }) =>
      String(input).endsWith("/api/v1/orders/0x01")
    );
    assert.equal(cowRequests.length, Math.ceil(pass / 2));
    assert.equal(fetchStatus.mock.callCount(), cowRequests.length);
  }
});

test("a database failure after a tradeable read is not reported as an unrecognised revert", async (t) => {
  t.mock.method(orderRepository, "markGateOpened", async () => {
    throw new Error("db down");
  });

  await assert.rejects(applyTradeability(storedOrder, { status: "success" }), /db down/);
});

test("only new triggered orders still awaiting a successful check are simulated", async (t) => {
  const since = new Date(1_000);
  const base = { ...storedOrder, order_hash: `0x${"22".repeat(32)}`, created_at: since };
  const triggered = { ...base, sentinel_filled_at: new Date(2_000) };
  t.mock.method(sentinelRepository, "getSentinelsAwaitingMatch", async () => []);
  t.mock.method(orderRepository, "getLiveOrders", async () => [
    { ...base, id: 1 },
    { ...triggered, id: 2 },
    { ...triggered, id: 3, gate_opened_at: new Date(3_000) },
    { ...triggered, id: 4, created_at: new Date(999) },
    { ...base, id: 5 },
  ]);
  const markReady = t.mock.method(orderRepository, "markGateOpened", async () => undefined);
  const updateStatus = t.mock.method(
    orderRepository,
    "updateLiveOrderStatus",
    async () => undefined
  );
  const authAbi = parseAbi(["function singleOrders(address,bytes32) view returns (bool)"]);
  const rpc = stubAggregate3(t, (calls, request) => {
    if (request === 0) {
      assert.equal(calls.length, 5);
      return calls.map((_, i) => ({
        success: true,
        returnData: encodeFunctionResult({
          abi: authAbi,
          functionName: "singleOrders",
          result: i !== 4,
        }),
      }));
    }
    assert.equal(calls.length, 1);
    return [{ success: true, returnData: TRADEABLE }];
  });

  await runOrderHealthCheck(since, false);

  assert.equal(rpc.mock.callCount(), 2);
  assert.deepEqual(
    markReady.mock.calls.map(({ arguments: args }) => args),
    [[2]]
  );
  assert.deepEqual(
    updateStatus.mock.calls.map(({ arguments: args }) => args),
    [[5, "canceled"]]
  );
});

/**
 * Answers both kinds of `eth_call`: Multicall3 batches through `batch`, and an order read on its
 * own (anything else) through `alone`, which returns the raw call result or throws a revert.
 */
function stubRpc(
  t: test.TestContext,
  batch: (calls: readonly Aggregate3Call[]) => Aggregate3Result[],
  alone: () => Hex | { revert: Hex }
) {
  const seen = { batches: 0, alone: 0 };
  t.mock.method(globalThis, "fetch", (async (_url: string, init: RequestInit) => {
    const { id, params } = JSON.parse(String(init.body));
    const data = params[0].data as Hex;
    if (
      data.startsWith(
        encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [[]] }).slice(
          0,
          10
        )
      )
    ) {
      seen.batches++;
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      const result = encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: batch(args[0] as readonly Aggregate3Call[]),
      });
      return Response.json({ jsonrpc: "2.0", id, result });
    }
    seen.alone++;
    const answer = alone();
    if (typeof answer === "string") return Response.json({ jsonrpc: "2.0", id, result: answer });
    return Response.json({
      jsonrpc: "2.0",
      id,
      error: { code: 3, message: "execution reverted", data: answer.revert },
    });
  }) as typeof fetch);
  return seen;
}

test("an order starved of gas inside a batch is read again on its own", async (t) => {
  // Order 1's owner burns the batch's gas: its siblings come back empty, not reverted.
  const seen = stubRpc(
    t,
    (calls) =>
      calls.map((_, i) =>
        i === 0 ? { success: true, returnData: TRADEABLE } : { success: false, returnData: "0x" }
      ),
    () => TRADEABLE
  );

  const results = await readOrdersTradeability([order(1), order(2), order(3)]);

  assert.deepEqual(
    results.map((r) => r.status),
    ["success", "success", "success"]
  );
  assert.deepEqual(seen, { batches: 1, alone: 2 });
});

test("an order that reverts with data is not read again", async (t) => {
  const seen = stubRpc(
    t,
    (calls) => calls.map(() => ({ success: false, returnData: NOT_YET })),
    () => TRADEABLE
  );
  const results = await readOrdersTradeability([order(1)]);
  assert.equal(results[0]?.status, "failure");
  assert.deepEqual(seen, { batches: 1, alone: 0 });
});

test("a revert without data even on its own is retried next pass instead of being recorded", async (t) => {
  const seen = stubRpc(
    t,
    (calls) => calls.map(() => ({ success: false, returnData: "0x" })),
    () => ({ revert: "0x" })
  );
  const setError = t.mock.method(orderRepository, "setOrderError", async () => undefined);
  const logged = t.mock.method(console, "error", () => undefined);

  const [result] = await readOrdersTradeability([order(1)]);
  await applyTradeability(liveOrder, result!);

  assert.deepEqual(seen, { batches: 1, alone: 1 });
  assert.equal(setError.mock.callCount(), 0);
  assert.equal(logged.mock.callCount(), 1);
});
