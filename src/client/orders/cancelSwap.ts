import { encodeFunctionData, type Address, type Hex } from "viem";
import composableCowAbi from "@/abi/composableCoW.json";
import type { PublicPolyswapOrder } from "@/backend/interfaces/PolyswapOrder";
import type { TxCall } from "@/client/tx";
import { COMPOSABLE_COW } from "@/shared/contracts";
import { shedRemoveOrderCalls, shedTransaction } from "@/shared/cowShed";

export type CancelOrderState = Pick<PublicPolyswapOrder, "status" | "order_hash">;

export type CancelOutcome =
  /** The order is live: its owner must call ComposableCoW.remove(orderHash). */
  | { kind: "remove_on_chain"; orderHash: Hex }
  /** Its creation transaction is not confirmed yet (still a draft, or no hash recorded). */
  | { kind: "confirming" }
  /** Already filled, cancelled, expired or errored: nothing to cancel. */
  | { kind: "final"; status: PublicPolyswapOrder["status"] }
  /** The server no longer has the order, e.g. a draft swept after 10 minutes. */
  | { kind: "gone" };

/**
 * Decides how to cancel from the server's current state, not the page's cached
 * copy. Only a confirmed live order can be cancelled: deleting a draft would not
 * stop a creation transaction that is already signed or queued.
 */
export function planCancel(order: CancelOrderState | null): CancelOutcome {
  if (!order) return { kind: "gone" };
  if (order.status === "draft") return { kind: "confirming" };
  if (order.status !== "live") return { kind: "final", status: order.status };
  return order.order_hash
    ? { kind: "remove_on_chain", orderHash: order.order_hash as Hex }
    : { kind: "confirming" };
}

/** An EOA order owned by its CoW Shed, and the sell tokens the poller already pulled into it. */
export interface ShedRemoval {
  account: Address;
  sellToken: Address;
  refund: bigint;
}

/**
 * The call removing a live order: `ComposableCoW.remove(orderHash)` sent by the Safe, or run by
 * the EOA's CoW Shed together with the return of any funds the poller pulled into it.
 */
export function removeOrderCalls(orderHash: Hex, shed?: ShedRemoval): TxCall[] {
  if (shed) {
    const calls = shedRemoveOrderCalls(orderHash, {
      token: shed.sellToken,
      to: shed.account,
      amount: shed.refund,
    });
    return [{ ...shedTransaction(shed.account, true, calls), value: 0n }];
  }
  const data = encodeFunctionData({
    abi: composableCowAbi,
    functionName: "remove",
    args: [orderHash],
  });
  return [{ to: COMPOSABLE_COW, data, value: 0n }];
}
