"use client";

import { useCallback, useMemo, useState } from "react";
import { encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import composableCowAbi from "@/abi/composableCoW.json";
import { apiService } from "@/services/api";
import { useSignAction } from "@/hooks/useSignAction";
import type { OrderViewModel } from "@/hooks/useOrders";
import { shedRemoveOrderCalls, shedTransaction } from "@/lib/cowShed";
import type { TxCall } from "@/services/tx";

export const COMPOSABLE_COW: Address = getAddress(
  process.env.NEXT_PUBLIC_COMPOSABLE_COW ?? "0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74"
);

export interface UseRemoveOrder {
  /**
   * Off-chain draft cancellation: signs an EIP-191 message and DELETEs the row.
   * Throws on failure.
   */
  deleteDraft: (orderId: number) => Promise<void>;

  /**
   * Build the calls removing a live order: `ComposableCoW.remove(orderHash)` from
   * the Safe, or from the EOA's CoW Shed along with the return of `refund` sell
   * tokens the poller already pulled into it. The caller passes these to
   * <TxSignModal calls={...} />. After the modal fires onConfirmed, the caller
   * MUST invoke `notifyRemoval(orderId)` to finalise server-side state.
   */
  buildRemoveLiveCalls: (
    order: Pick<OrderViewModel, "ownerType" | "sellToken">,
    orderHash: Hex,
    account: Address,
    refund?: bigint
  ) => TxCall[];

  /**
   * Server-side finalisation after the on-chain remove() has been confirmed.
   * The endpoint verifies removal via `singleOrders[owner][orderHash]` on-chain.
   * Throws on failure.
   */
  notifyRemoval: (orderId: number) => Promise<void>;

  pending: boolean;
  error: string | null;
}

export function useRemoveOrder(): UseRemoveOrder {
  const { signAction } = useSignAction();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deleteDraft = useCallback(
    async (orderId: number) => {
      setPending(true);
      setError(null);
      try {
        const signed = await signAction("cancel_draft", String(orderId));
        await apiService.deleteDraftOrder(orderId, signed.signature, signed.timestamp);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Failed to delete draft order";
        setError(msg);
        throw e;
      } finally {
        setPending(false);
      }
    },
    [signAction]
  );

  const notifyRemoval = useCallback(
    async (orderId: number) => {
      setPending(true);
      setError(null);
      try {
        const signed = await signAction("notify_remove", String(orderId));
        await apiService.notifyRemoveOrder(orderId, signed.signature, signed.timestamp);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Failed to notify removal";
        setError(msg);
        throw e;
      } finally {
        setPending(false);
      }
    },
    [signAction]
  );

  const buildRemoveLiveCalls = useCallback<UseRemoveOrder["buildRemoveLiveCalls"]>(
    (order, orderHash, account, refund = 0n) => {
      if (order.ownerType === "cowshed") {
        const calls = shedRemoveOrderCalls(COMPOSABLE_COW, orderHash, {
          token: order.sellToken,
          to: account,
          amount: refund,
        });
        return [{ ...shedTransaction(account, true, calls), value: 0n }];
      }
      const data = encodeFunctionData({
        abi: composableCowAbi,
        functionName: "remove",
        args: [orderHash],
      });
      return [{ to: COMPOSABLE_COW, data, value: 0n }];
    },
    []
  );

  return useMemo(
    () => ({ deleteDraft, buildRemoveLiveCalls, notifyRemoval, pending, error }),
    [deleteDraft, buildRemoveLiveCalls, notifyRemoval, pending, error]
  );
}
