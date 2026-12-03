import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiItem,
  type Hex,
  type PublicClient,
} from "viem";

process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/polyswap_migration_test";
process.env.RPC_URL = "http://127.0.0.1:1";
const { resolveTriggerMatch } = await import("@/backend/listener/orderHealth/sentinelMatches");
const { runOrderHealthCheck } = await import("@/backend/listener/cron/orderHealthCheck");
const { toPublicPolyswapOrders } = await import("@/backend/utils/publicPolyswapOrder");
const { listenerCursor } = await import("@/backend/db/listenerCursor");
const { orderRepository } = await import("@/backend/db/orderRepository");
const { sentinelRepository } = await import("@/backend/db/sentinelRepository");
const { getPolymarketOrderService } = await import("@/backend/polymarket/clob");
const { getPublicClient } = await import("@/backend/rpc/clients");
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";

const EXCHANGE = "0xE111180000d2663C0091e4f400237545B87B996B";
const ORDER: Hex = `0x${"11".repeat(32)}`;
const FIRST: Hex = `0x${"22".repeat(32)}`;
const SECOND: Hex = `0x${"33".repeat(32)}`;
const event = parseAbiItem(
  "event OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint8 side, uint256 tokenId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee, bytes32 builder, bytes32 metadata)"
);

function receipt(blockNumber: bigint, makerAmountFilled: bigint) {
  return {
    blockNumber,
    transactionIndex: 0,
    status: "success",
    logs: [
      {
        address: EXCHANGE,
        topics: encodeEventTopics({
          abi: [event],
          args: { orderHash: ORDER, maker: EXCHANGE, taker: EXCHANGE },
        }),
        data: encodeAbiParameters(event.inputs.slice(3), [
          0,
          1n,
          makerAmountFilled,
          5n,
          0n,
          ORDER,
          ORDER,
        ]),
      },
    ],
  } as unknown as Awaited<ReturnType<PublicClient["getTransactionReceipt"]>>;
}

test("the fill that crosses 10% supplies the timestamp even when history is newest first", async () => {
  const firstTime = new Date(1_000);
  const crossingTime = new Date(2_000);
  const client = {
    getTransactionReceipt: async ({ hash }: { hash: Hex }) =>
      hash === FIRST ? receipt(1n, 60n) : receipt(2n, 40n),
  };
  assert.equal(
    await resolveTriggerMatch(
      client,
      EXCHANGE,
      ORDER,
      1_000n,
      new Map([
        [SECOND, crossingTime],
        [FIRST, firstTime],
      ])
    ),
    crossingTime
  );
  assert.equal(
    await resolveTriggerMatch(client, EXCHANGE, ORDER, 1_000n, new Map([[FIRST, firstTime]])),
    null
  );
});

test("the API exposes the shared match date only for orders created from the cutover", async (t) => {
  const cutover = new Date(1_000);
  const matchedAt = new Date(3_000);
  t.mock.method(listenerCursor, "getTriggerSyncStart", async () => cutover);
  const row = {
    start_time: cutover,
    end_time: new Date(9_000),
    created_at: cutover,
    sentinel_filled_at: matchedAt,
  } as PolyswapOrderRow;
  const output = await toPublicPolyswapOrders([
    { ...row, created_at: new Date(999) },
    row,
    { ...row, sentinel_filled_at: null },
  ]);
  assert.deepEqual(
    output.map(({ trigger_matched_at }) => trigger_matched_at),
    [null, matchedAt.toISOString(), null]
  );
});

test("the listener can record a trigger after CoW has settled every linked swap", async (t) => {
  const since = new Date(1_000);
  const matchedAt = new Date(3_000);
  const sentinel = {
    id: 21,
    protocol_version: "v1",
    neg_risk: false,
    exchange_address: EXCHANGE,
    polymarket_order_hash: ORDER,
    polymarket_maker_amount: "1000",
    created_at: since,
    conditionId: null,
  } as Awaited<ReturnType<typeof sentinelRepository.getSentinelsAwaitingMatch>>[number];
  t.mock.method(sentinelRepository, "getSentinelsAwaitingMatch", async () => [sentinel]);
  const record = t.mock.method(sentinelRepository, "recordTriggerMatch", async () => undefined);
  t.mock.method(orderRepository, "getLiveOrders", async () => []);
  const service = getPolymarketOrderService();
  t.mock.method(service, "initialize", async () => undefined);
  t.mock.method(service, "listConfirmedOrderMatches", async () => new Map([[FIRST, matchedAt]]));
  t.mock.method(getPublicClient(), "getTransactionReceipt", async () => receipt(1n, 100n));

  await runOrderHealthCheck(since, false);

  assert.deepEqual(
    record.mock.calls.map(({ arguments: args }) => args),
    [[21, matchedAt]]
  );
});
