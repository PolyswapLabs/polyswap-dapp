import type { Address, Hex } from "viem";
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";
import { orderRepository } from "@/backend/db/orderRepository";
import { getPublicClient } from "@/backend/rpc/clients";
import { cowShedFundingReads, hasFundingShortfall } from "@/shared/cowShed";

/**
 * CoW Shed orders are funded at settlement by the poller pulling the sell amount from the EOA.
 * Once an order is tradeable, flag a balance or allowance shortfall that would leave it unfillable.
 */
export async function flagCowShedFundingShortfall(order: PolyswapOrderRow): Promise<void> {
  if (order.owner_type !== "cowshed" || !order.poller_schedule_id || !order.order_uid) return;
  const state = await getPublicClient().multicall({
    allowFailure: false,
    contracts: cowShedFundingReads({
      pollerScheduleId: order.poller_schedule_id as Hex,
      orderUid: order.order_uid,
      sellToken: order.sell_token as Address,
      account: order.account as Address,
    }),
  });
  if (hasFundingShortfall(state, BigInt(order.sell_amount))) {
    await orderRepository.setOrderError(
      order.id,
      "InsufficientFunding",
      "Your wallet's balance or approval no longer covers this swap",
      null
    );
  }
}
