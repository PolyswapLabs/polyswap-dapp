import assert from "node:assert/strict";
import { test } from "node:test";
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";

process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/polyswap_migration_test";
process.env.ENVIRONMENT = "local";
process.env.RPC_URL = "http://127.0.0.1:1";

const { orderRepository } = await import("@/backend/db/orderRepository");
const { backfillOrderUids } = await import("@/backend/listener/startup/backfillOrderUids");

const ADDRESS = "0x1111111111111111111111111111111111111111";

const liveOrder = {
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

for (const handler of [null, ""]) {
  test(`backfill skips an order with handler ${JSON.stringify(handler)}`, async (t) => {
    t.mock.method(orderRepository, "getLiveOrdersWithoutUid", (async () => [
      { ...liveOrder, order_hash: `0x${"22".repeat(32)}`, handler },
    ]) as never);
    const errors = t.mock.method(console, "error", () => undefined);

    await backfillOrderUids();

    assert.equal(errors.mock.callCount(), 0);
  });
}
