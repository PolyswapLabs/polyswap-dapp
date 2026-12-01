"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import { ordersQueryKey } from "@/hooks/useOrders";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { getOrderById } from "@/client/api/polyswapApi";
import type { Address, Hex } from "viem";
import { planCancel, removeOrderCalls, type CancelOutcome } from "@/client/orders/cancelSwap";
import { finalizeRemoval } from "@/client/orders/finalizeRemoval";
import { clearPendingTx, isActionSettledByOrder, type PendingTxAction } from "@/client/pendingTx";
import { usePendingTx } from "@/hooks/usePendingTx";
import type { TxCall } from "@/client/tx";
import type { useCowShedOrderFunds } from "@/hooks/useCowShedOrderFunds";
import { getErrorMessage } from "@/utils/errors";

const REMOVAL_PENDING_NOTICE = "Cancelled on-chain. The swap's status updates within a minute.";
const CONFIRMING_ERROR = "This swap is still being confirmed on-chain. Try again in a few seconds.";

const FINAL_NOTICE: Partial<Record<string, string>> = {
  filled: "This swap has already been filled.",
  canceled: "This swap is already cancelled.",
  expired: "This swap has already expired.",
  errored: "This swap stopped with an error, so there is nothing to cancel.",
};

/**
 * `cancel` removes a live swap (`ComposableCoW.remove`) from its owner: the Safe, or the EOA's
 * CoW Shed. `withdraw` returns sell tokens stranded in a CoW Shed by a swap that never settled.
 * The order's state is read fresh from the server first, since the page's copy can be stale.
 *
 * While a transaction sent for the order (its creation, cancellation or withdrawal) has no known
 * outcome, `pendingTx` names that action and `checkStatus` reopens the signing modal on it.
 */
export function useCancelSwap(
  order: OrderViewModel | null,
  shedFunds: ReturnType<typeof useCowShedOrderFunds>,
  marketQuestion?: string
) {
  const { address } = useAccount();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [signOpen, setSignOpen] = useState(false);
  // `account`: the wallet the calls were built for; the modal never sends from another one.
  const [signing, setSigning] = useState<{
    action: PendingTxAction;
    calls: TxCall[];
    account: Address;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set once remove() has executed: the cancel stays disabled so it is never sent twice.
  const [removedOnChain, setRemovedOnChain] = useState(false);

  const closeSignModal = () => {
    setSignOpen(false);
    setSigning(null);
  };

  const refreshOrders = () => queryClient.invalidateQueries({ queryKey: ordersQueryKey(address) });

  const orderId = order?.numericId;
  const pendingCreate = usePendingTx(address, orderId, "create");
  const pendingCancel = usePendingTx(address, orderId, "cancel");
  const pendingWithdraw = usePendingTx(address, orderId, "withdraw");
  const pendingTx: PendingTxAction | null = pendingCreate
    ? "create"
    : pendingCancel
      ? "cancel"
      : pendingWithdraw
        ? "withdraw"
        : null;

  // The server shows the result even when the user never checks back: settle the saved record.
  const phase = order?.phase;
  const signingAction = signing?.action;
  useEffect(() => {
    if (!address || orderId === undefined || !phase) return;
    for (const [action, pending] of [
      ["create", pendingCreate],
      ["cancel", pendingCancel],
    ] as const) {
      if (pending && isActionSettledByOrder(action, phase)) {
        clearPendingTx(address, { orderId, action });
        // A modal still checking on it has nothing left to wait for: the page shows the result.
        if (signingAction === action) {
          setSignOpen(false);
          setSigning(null);
        }
      }
    }
  }, [address, orderId, phase, pendingCreate, pendingCancel, signingAction]);

  /** Opens the signing modal on the order's pending transaction, to check on it. */
  const checkStatus = () => {
    if (!pendingTx) return;
    setError(null);
    if (!address) return;
    setSigning({ action: pendingTx, calls: [], account: address });
    setSignOpen(true);
  };

  // The refund is re-read right before building the removal: the poller may have just pulled funds.
  const buildRemoval = async (orderHash: Hex, account: Address): Promise<TxCall[]> => {
    if (order?.ownerType !== "cowshed") return removeOrderCalls(orderHash);
    const refund = (await shedFunds.refetch()).data?.refund ?? 0n;
    return removeOrderCalls(orderHash, { account, sellToken: order.sellToken, refund });
  };

  const openSigning = async (action: "cancel" | "withdraw", orderHash: Hex) => {
    if (!address) return;
    setSigning({ action, calls: await buildRemoval(orderHash, address), account: address });
    setSignOpen(true);
  };

  const applyOutcome = async (outcome: CancelOutcome) => {
    switch (outcome.kind) {
      case "remove_on_chain":
        await openSigning("cancel", outcome.orderHash);
        return;
      case "confirming":
        setError(CONFIRMING_ERROR);
        return;
      case "final":
        setNotice(FINAL_NOTICE[outcome.status] ?? "This swap can no longer be cancelled.");
        return;
      case "gone":
        router.push("/dashboard");
    }
  };

  const cancel = async () => {
    if (!order || pending) return;
    setError(null);
    setNotice(null);
    setPending(true);
    try {
      const outcome = planCancel(await getOrderById(order.numericId));
      // Whatever happened, show the server's current state.
      void refreshOrders();
      await applyOutcome(outcome);
    } catch (err) {
      setError(`Couldn't cancel the swap. ${getErrorMessage(err, "Try again in a moment.")}`);
    } finally {
      setPending(false);
    }
  };

  const withdraw = async () => {
    if (!order?.orderHash || pending) return;
    setError(null);
    try {
      await openSigning("withdraw", order.orderHash);
    } catch (err) {
      setError(
        `Couldn't prepare the withdrawal. ${getErrorMessage(err, "Try again in a moment.")}`
      );
    }
  };

  const onConfirmed = async () => {
    if (!order) return;
    if (signing?.action === "create") {
      closeSignModal();
      void refreshOrders();
      return;
    }
    if (signing?.action === "withdraw") {
      closeSignModal();
      void shedFunds.refetch();
      return;
    }
    setRemovedOnChain(true);
    const outcome = await finalizeRemoval(order.numericId);
    closeSignModal();
    void refreshOrders();
    if (outcome === "canceled") {
      router.push("/dashboard");
      return;
    }
    // The listener's order-health check records the removal on its next pass.
    setNotice(REMOVAL_PENDING_NOTICE);
  };

  // The market question is what users recognise; the nickname is a fallback while it loads.
  const cancelSummary = useMemo(
    () =>
      order ? <>Cancel your swap on &ldquo;{marketQuestion ?? order.nickname}&rdquo;</> : null,
    [order, marketQuestion]
  );

  const summaries: Record<PendingTxAction, ReactNode> = {
    create: <>Create your swap</>,
    cancel: cancelSummary,
    withdraw: <>Withdraw your funds back to your wallet</>,
  };

  const modalProps = order &&
    signing && {
      open: signOpen,
      onClose: closeSignModal,
      wallet: order.ownerType === "cowshed" ? ("eoa" as const) : ("safe" as const),
      target: { orderId: order.numericId, action: signing.action },
      account: signing.account,
      calls: signing.calls,
      onConfirmed: () => void onConfirmed(),
      summary: summaries[signing.action],
    };

  return {
    cancel,
    withdraw,
    pending: pending || removedOnChain,
    pendingTx,
    checkStatus,
    error,
    notice,
    modalProps,
  };
}
