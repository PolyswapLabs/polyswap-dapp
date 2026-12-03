import { zeroHash, type Address, type Hex } from "viem";
import type { ConditionalOrderParams, PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";
import { syncCowOrderStatus } from "@/backend/listener/orderHealth/cowOrderbookSync";
import { flagCowShedFundingShortfall } from "@/backend/listener/orderHealth/cowShedFunding";
import { expireIfNeeded } from "@/backend/listener/orderHealth/expiry";
import { extractRevertData, recordRevert } from "@/backend/listener/orderHealth/revertClassifier";
import { syncSentinelMatches } from "@/backend/listener/orderHealth/sentinelMatches";
import { createLogger } from "@/backend/logger";
import {
  readOrderAuthorizations,
  readOrdersTradeability,
  type TradeabilityResult,
} from "@/backend/rpc/composableCow";
import { orderRepository } from "@/backend/db/orderRepository";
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
  await orderRepository.markGateOpened(order.id);
  await flagCowShedFundingShortfall(order).catch((err: unknown) =>
    log.warn(`order ${order.id}: funding check failed`, err)
  );
}

function needsTradeabilityCheck(order: PolyswapOrderRow, since: Date): boolean {
  return (
    order.created_at >= since &&
    Boolean(order.sentinel_filled_at) &&
    !order.gate_opened_at &&
    Boolean(order.handler) &&
    Boolean(order.salt)
  );
}

async function retrySentinelActivation(order: PolyswapOrderRow): Promise<void> {
  if (
    order.sentinel_id === null ||
    !order.transaction_hash ||
    (order.sentinel_status !== "prepared" && order.sentinel_status !== "activating")
  ) {
    return;
  }
  await activateSentinel(order.sentinel_id, order.transaction_hash, {
    handler: order.handler,
    polymarketOrderHash: order.polymarket_order_hash,
    makerAmount: order.polymarket_maker_amount,
  });
}

async function findRemovedOrders(live: readonly PolyswapOrderRow[]): Promise<Set<number>> {
  const orders = live.filter((order) => order.order_hash);
  if (!orders.length) return new Set();
  try {
    const results = await readOrderAuthorizations(
      orders.map((order) => ({ owner: order.owner as Address, orderHash: order.order_hash as Hex }))
    );
    return new Set(orders.filter((_, i) => results[i] === false).map(({ id }) => id));
  } catch (error) {
    log.warn("could not check order authorizations", error);
    return new Set();
  }
}

export async function runOrderHealthCheck(since: Date, checkCowStatus: boolean): Promise<void> {
  await syncSentinelMatches(since).catch((error: unknown) =>
    log.warn("could not sync Polymarket matches", error)
  );
  const live = await orderRepository.getLiveOrders();
  const removed = await findRemovedOrders(live);
  const checks: Array<{ order: PolyswapOrderRow; owner: Address; params: ConditionalOrderParams }> =
    [];

  for (const order of live) {
    try {
      if (removed.has(order.id)) {
        await orderRepository.updateLiveOrderStatus(order.id, "canceled");
        continue;
      }
      if (await expireIfNeeded(order)) continue;
      await retrySentinelActivation(order);
      if (needsTradeabilityCheck(order, since)) {
        checks.push({
          order,
          owner: order.owner as Address,
          params: {
            handler: order.handler as Address,
            salt: order.salt as Hex,
            staticInput: reconstructStaticInput(order),
          },
        });
      }
      // CoW events normally settle the row. Repair missing UIDs and reconcile swaps stuck after a trigger.
      const triggeredAt = order.gate_opened_at ?? order.sentinel_filled_at;
      if (
        checkCowStatus &&
        (!order.order_uid ||
          (triggeredAt &&
            Date.now() - triggeredAt.getTime() >= COW_STATUS_CHECK_INTERVAL_SECONDS * 1000))
      ) {
        await syncCowOrderStatus(order);
      }
    } catch (err) {
      log.error(`order ${order.id} crashed`, err);
    }
  }

  const results = await readOrdersTradeability(checks);
  for (const [i, { order }] of checks.entries()) {
    const result = results[i];
    if (!result) continue;
    try {
      await applyTradeability(order, result);
    } catch (error) {
      log.error(`order ${order.id} tradeability update failed`, error);
    }
  }
}

let job: ReturnType<typeof createIntervalJob> | null = null;
export function startOrderHealthCheck(since: Date, intervalSeconds = 60): void {
  if (job) return;
  // Round up for custom health intervals so CoW is never polled sooner than configured.
  const passesPerCowStatusCheck = Math.ceil(COW_STATUS_CHECK_INTERVAL_SECONDS / intervalSeconds);
  let pass = 0;
  job = createIntervalJob("order-health", () => {
    const checkCowStatus = pass === 0;
    pass = (pass + 1) % passesPerCowStatusCheck;
    return runOrderHealthCheck(since, checkCowStatus);
  });
  job.start(intervalSeconds * 1000);
  log.debug(
    `every ${intervalSeconds}s; CoW status every ${passesPerCowStatusCheck * intervalSeconds}s`
  );
}

export function stopOrderHealthCheck(): void {
  job?.stop();
  job = null;
}
