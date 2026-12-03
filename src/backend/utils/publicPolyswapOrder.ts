import type { PolyswapOrderRow, PublicPolyswapOrder } from "@/backend/interfaces/PolyswapOrder";
import { listenerCursor } from "@/backend/db/listenerCursor";

/** Keep the public API aligned with the fields consumed by the current UI. */
function serializeOrder(
  order: PolyswapOrderRow,
  triggerSyncStart: Date | null
): PublicPolyswapOrder {
  return {
    id: order.id,
    order_hash: order.order_hash,
    owner: order.owner,
    owner_type: order.owner_type,
    poller_schedule_id: order.poller_schedule_id,
    sell_token: order.sell_token,
    buy_token: order.buy_token,
    sell_amount: order.sell_amount,
    start_time: order.start_time.toISOString(),
    end_time: order.end_time.toISOString(),
    market_id: order.market_id,
    outcome_selected: order.outcome_selected,
    bet_percentage: order.bet_percentage,
    status: order.status,
    order_uid: order.order_uid,
    last_error_reason: order.last_error_reason,
    last_error_retry_at: order.last_error_retry_at,
    filled_at: order.filled_at?.toISOString() ?? null,
    gate_opened_at: order.gate_opened_at?.toISOString() ?? null,
    trigger_matched_at:
      triggerSyncStart && order.created_at >= triggerSyncStart
        ? (order.sentinel_filled_at?.toISOString() ?? null)
        : null,
    actual_sell_amount: order.actual_sell_amount,
    actual_buy_amount: order.actual_buy_amount,
    created_at: order.created_at.toISOString(),
  };
}

export async function toPublicPolyswapOrders(
  orders: PolyswapOrderRow[]
): Promise<PublicPolyswapOrder[]> {
  const start = orders.some(({ sentinel_filled_at }) => sentinel_filled_at)
    ? await listenerCursor.getTriggerSyncStart()
    : null;
  return orders.map((order) => serializeOrder(order, start));
}

export async function toPublicPolyswapOrder(order: PolyswapOrderRow): Promise<PublicPolyswapOrder> {
  const start = order.sentinel_filled_at ? await listenerCursor.getTriggerSyncStart() : null;
  return serializeOrder(order, start);
}
