import { zeroHash, type Address, type Hex } from "viem";
import type { ConditionalOrderParams, PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";
import { syncCowOrderStatus } from "@/backend/listener/orderHealth/cowOrderbookSync";
import { flagCowShedFundingShortfall } from "@/backend/listener/orderHealth/cowShedFunding";
import { expireIfNeeded } from "@/backend/listener/orderHealth/expiry";
import { extractRevertData, recordRevert } from "@/backend/listener/orderHealth/revertClassifier";
import { createLogger } from "@/backend/logger";
import { readOrdersTradeability, type TradeabilityResult } from "@/backend/rpc/composableCow";
import { orderRepository } from "@/backend/db/orderRepository";
import { sentinelRepository } from "@/backend/db/sentinelRepository";
import { activateSentinel } from "@/backend/services/polymarketSentinelService";
import { encodeStaticInput } from "@/backend/utils/conditionalOrderCodec";
import { createIntervalJob } from "./intervalJob";

const log = createLogger("order-health");
const COW_STATUS_CHECK_INTERVAL_SECONDS = 2 * 60;

/**
 * Reconstruct staticInput from a DB row, byte-identical to the on-chain commit (else H(params)
 * mismatches → SingleOrderNotAuthed). Pre-makerAmount orders have a null column → legacy 9-field layout.
 */
export function reconstructStaticInput(order: PolyswapOrderRow): Hex {
  return encodeStaticInput({
    sellToken: order.sell_token as Address,
    buyToken: order.buy_token as Address,
    receiver: order.receiver as Address,
    sellAmount: BigInt(order.sell_amount),
    minBuyAmount: BigInt(order.min_buy_amount),
    t0: BigInt(Math.floor(new Date(order.start_time).getTime() / 1000)),
    t: BigInt(Math.floor(new Date(order.end_time).getTime() / 1000)),
    polymarketOrderHash: (order.polymarket_order_hash ?? zeroHash) as Hex,
    appData: (order.app_data ?? zeroHash) as Hex,
    polymarketMakerAmount:
      order.polymarket_maker_amount == null ? null : BigInt(order.polymarket_maker_amount),
  });
}

/** Returns false when the retry failed and this order should wait for the next tick. */
async function retrySentinelActivation(order: PolyswapOrderRow): Promise<boolean> {
  if (order.sentinel_id === null || !order.transaction_hash) return true;
  try {
    await activateSentinel(order.sentinel_id, order.transaction_hash, {
      handler: order.handler,
      polymarketOrderHash: order.polymarket_order_hash,
      makerAmount: order.polymarket_maker_amount,
    });
    return true;
  } catch (error) {
    log.warn(`sentinel activation retry failed for order ${order.id}`, error);
    return false;
  }
}

// The first success opens the gate, which lets the UI distinguish "still waiting for trigger"
// from "trigger fired, waiting for the swap to settle".
async function markFillable(order: PolyswapOrderRow): Promise<void> {
  await orderRepository.clearOrderError(order.id);
  if (!order.gate_opened_at) {
    await orderRepository.markGateOpened(order.id);
    await sentinelRepository.markSentinelFilledForOrder(order.id);
  }
}

/** Runs the off-chain steps before the tradeability read; null when the order is done for this pass. */
async function prepareTradeabilityCheck(
  order: PolyswapOrderRow
): Promise<ConditionalOrderParams | null> {
  // Without these the conditional-order params can't be reconstructed.
  if (!order.handler || !order.salt) return null;

  if (await expireIfNeeded(order)) return null;
  if (!(await retrySentinelActivation(order))) return null;

  return {
    handler: order.handler as Address,
    salt: order.salt as Hex,
    staticInput: reconstructStaticInput(order),
  };
}

/** Records one order's result from the batched `getTradeableOrderWithSignature` read. */
export async function applyTradeability(
  order: PolyswapOrderRow,
  result: TradeabilityResult
): Promise<void> {
  if (result.status === "failure") {
    const data = extractRevertData(result.error);
    // Empty revert data says nothing about the order (it was already re-read on its own in case a
    // batched sibling starved it), so it never gets classified: it is read again next pass.
    if (data && data !== "0x") await recordRevert(order, data);
    else log.error(`unrecognised error for order ${order.id}`, result.error);
    return;
  }
  await markFillable(order);
  await flagCowShedFundingShortfall(order).catch((err: unknown) =>
    log.warn(`order ${order.id}: funding check failed`, err)
  );
}

/** Prepares every order, isolating failures; returns the orders whose tradeability must be read. */
async function prepareChecks(live: PolyswapOrderRow[]) {
  const prepared = new Map<number, ConditionalOrderParams | null>();
  for (const order of live) {
    try {
      prepared.set(order.id, await prepareTradeabilityCheck(order));
    } catch (err) {
      log.error(`order ${order.id} crashed`, err);
    }
  }
  return prepared;
}

/** One batched read for every prepared order; a failed read leaves those orders unresolved. */
async function readTradeability(
  live: PolyswapOrderRow[],
  prepared: Map<number, ConditionalOrderParams | null>
): Promise<Map<number, TradeabilityResult>> {
  const checks = live.flatMap((order) => {
    const params = prepared.get(order.id);
    return params ? [{ order, params }] : [];
  });
  if (checks.length === 0) return new Map();
  try {
    const results = await readOrdersTradeability(
      checks.map(({ order, params }) => ({ owner: order.owner as Address, params }))
    );
    return new Map(checks.map(({ order }, i) => [order.id, results[i] as TradeabilityResult]));
  } catch (err) {
    log.error(`tradeability read failed for ${checks.length} order(s)`, err);
    return new Map();
  }
}

async function runOrderHealthCheck(checkCowStatus: boolean): Promise<void> {
  const live = await orderRepository.getLiveOrders();
  if (live.length === 0) {
    log.debug("no live orders to check");
    return;
  }
  log.debug(`checking ${live.length} live order(s)`);
  const prepared = await prepareChecks(live);
  const results = await readTradeability(live, prepared);
  for (const order of live) {
    // An order whose preparation crashed is skipped for this pass, as before.
    if (!prepared.has(order.id)) continue;
    try {
      const result = results.get(order.id);
      if (result) await applyTradeability(order, result);
      if (checkCowStatus) await syncCowOrderStatus(order);
    } catch (err) {
      log.error(`order ${order.id} crashed`, err);
    }
  }
}

let passesPerCowStatusCheck = 0;
let pass = 0;
const job = createIntervalJob("order-health", () => {
  const checkCowStatus = pass === 0;
  pass = (pass + 1) % passesPerCowStatusCheck;
  return runOrderHealthCheck(checkCowStatus);
});

export function startOrderHealthCheck(intervalSeconds = 60): void {
  if (passesPerCowStatusCheck > 0) return;
  // Round up for custom health intervals so CoW is never polled sooner than configured.
  passesPerCowStatusCheck = Math.ceil(COW_STATUS_CHECK_INTERVAL_SECONDS / intervalSeconds);
  job.start(intervalSeconds * 1000);
  log.debug(
    `every ${intervalSeconds}s; CoW status every ${passesPerCowStatusCheck * intervalSeconds}s`
  );
}

export function stopOrderHealthCheck(): void {
  job.stop();
  passesPerCowStatusCheck = 0;
  pass = 0;
}
