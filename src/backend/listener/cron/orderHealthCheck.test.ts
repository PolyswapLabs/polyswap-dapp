import { describe, expect, it, vi } from "vitest";
import type { DatabasePolyswapOrder } from "@/backend/interfaces/PolyswapOrder";
import { OrderUidCalculationService } from "@/backend/services/orderUidCalculationService";
import { TransactionEncodingService } from "@/backend/services/transactionEncodingService";
import { decodeStaticInput } from "../eventDecoder";
import { reconstructStaticInput } from "./orderHealthCheck";

vi.mock("@/backend/services/databaseService", () => ({ DatabaseService: {} }));
vi.mock("@/backend/services/polymarketSentinelService", () => ({ activateSentinel: vi.fn() }));
vi.mock("@/backend/services/polymarketAPIService", () => ({ PolymarketAPIService: {} }));

// CoW Shed order: owned by the shed, settling to the EOA.
const order = {
  owner: "0x49c42cd9f2d5c46844d499ab8eccaaa594312a0a",
  receiver: "0x1111111111111111111111111111111111111111",
  sell_token: "0x2791bca1f2de4661ed88a30c99a7a9449aa84174",
  buy_token: "0x7ceb23fd6bc0add59e62ac25578270cff1b9f619",
  sell_amount: "1000000",
  min_buy_amount: "1",
  start_time: new Date("2026-10-17T00:00:00Z"),
  end_time: new Date("2026-11-17T00:00:00Z"),
  polymarket_order_hash: `0x${"aa".repeat(32)}`,
  app_data: `0x${"bb".repeat(32)}`,
  polymarket_maker_amount: "5000000",
} as DatabasePolyswapOrder;

describe("order reconstruction from a DB row", () => {
  it("uses the stored receiver, not the on-chain owner", () => {
    expect(decodeStaticInput(reconstructStaticInput(order)).receiver.toLowerCase()).toBe(
      order.receiver
    );
    expect(OrderUidCalculationService.createPolyswapOrderDataFromDbOrder(order).receiver).toBe(
      order.receiver
    );
  });

  it("is byte-identical to the staticInput committed at creation", () => {
    const committed = TransactionEncodingService.encodePolyswapOrderData(
      OrderUidCalculationService.createPolyswapOrderDataFromDbOrder(order)
    );
    expect(reconstructStaticInput(order)).toBe(committed);
  });
});
