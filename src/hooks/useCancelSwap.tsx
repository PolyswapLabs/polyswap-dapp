"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, usePublicClient } from "wagmi";
import { polygon } from "wagmi/chains";
import { ordersQueryKey } from "@/hooks/useOrders";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { getOrderById } from "@/client/api/polyswapApi";
import { erc20Abi, parseAbi, type Address, type Hex } from "viem";
import { planCancel, removeOrderCalls, type CancelOutcome } from "@/client/orders/cancelSwap";
import { finalizeRemoval } from "@/client/orders/finalizeRemoval";
import { resumeCowShedCalls, resumeSafeCalls } from "@/client/orders/createOrder";
import {
  clearCreationSigning,
  clearPendingTx,
  confirmCreationSigning,
  isActionSettledByOrder,
  parseCreationSigning,
  readCreationSigningSnapshot,
  readPendingTx,
  type OrderTxAction,
} from "@/client/pendingTx";
import { useCreationSigning, usePendingTx } from "@/hooks/usePendingTx";
import type { TxCall } from "@/client/tx";
import type { ShedFunds } from "@/hooks/useDashboardFunds";
import { getErrorMessage } from "@/utils/errors";
import { COMPOSABLE_COW } from "@/shared/contracts";
import { COMPOSABLE_COW_POLLER } from "@/shared/cowShed";
import { useRuntimeConfig } from "@/components/providers/RuntimeConfigProvider";

const AUTHORIZATION_ABI = parseAbi(["function singleOrders(address, bytes32) view returns (bool)"]);

export type DraftSigningState =
  | "ready"
  | "submitted"
  | "confirmed"
  | "unavailable"
  | "expired"
  | "paused";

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
 * CoW Shed, which also returns what it can of the order's sell token. The order's state is read
 * fresh from the server first, since the page's copy can be stale.
 *
 * While a transaction sent for the order (its creation or cancellation) has no known outcome,
 * `pendingTx` names that action and `checkStatus` reopens the signing modal on it.
 */
export function useCancelSwap(
  order: OrderViewModel | null,
  shedFunds: ShedFunds,
  marketQuestion?: string
) {
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: polygon.id });
  const { orderCreationDisabled } = useRuntimeConfig();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [signOpen, setSignOpen] = useState(false);
  // `account`: the wallet the calls were built for; the modal never sends from another one.
  const [signing, setSigning] = useState<{
    action: OrderTxAction;
    calls: TxCall[];
    account: Address;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [resuming, setResuming] = useState(false);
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
  const savedCreation = useCreationSigning(address, orderId);
  const creation =
    savedCreation && savedCreation.orderHash.toLowerCase() === order?.orderHash?.toLowerCase()
      ? savedCreation
      : null;
  const pendingCreate = usePendingTx(
    address,
    orderId === undefined ? null : { action: "create", orderId }
  );
  const pendingCancel = usePendingTx(
    address,
    orderId === undefined ? null : { action: "cancel", orderId }
  );
  const pendingTx: OrderTxAction | null = pendingCreate
    ? "create"
    : pendingCancel
      ? "cancel"
      : null;

  // The server shows the result even when the user never checks back: settle the saved record.
  const phase = order?.phase;
  let draftSigning: DraftSigningState | null = null;
  if (order && phase === "draft") {
    if (pendingCreate) draftSigning = "submitted";
    else if (creation?.confirmed) draftSigning = "confirmed";
    else if (order.endTime.getTime() <= Date.now()) draftSigning = "expired";
    else if (orderCreationDisabled) draftSigning = "paused";
    else draftSigning = creation ? "ready" : "unavailable";
  }
  const signingAction = signing?.action;
  useEffect(() => {
    if (!address || orderId === undefined || !phase) return;
    if (phase !== "draft") {
      if (savedCreation) clearCreationSigning(address, orderId);
      if (signingAction === "create") {
        setSignOpen(false);
        setSigning(null);
      }
    }
    for (const [action, pending] of [
      ["create", pendingCreate],
      ["cancel", pendingCancel],
    ] as const) {
      if (pending && isActionSettledByOrder(action, phase)) {
        clearPendingTx(address, { action, orderId });
        // A modal still checking on it has nothing left to wait for: the page shows the result.
        if (signingAction === action) {
          setSignOpen(false);
          setSigning(null);
        }
      }
    }
  }, [address, orderId, phase, savedCreation, pendingCreate, pendingCancel, signingAction]);

  /** Opens the signing modal on the order's pending transaction, to check on it. */
  const checkStatus = () => {
    if (!pendingTx) return;
    setError(null);
    if (!address) return;
    const legacyCreationCalls =
      pendingTx === "create" &&
      !creation &&
      !orderCreationDisabled &&
      order &&
      order.endTime.getTime() > Date.now()
        ? pendingCreate?.calls
        : undefined;
    setSigning({ action: pendingTx, calls: legacyCreationCalls ?? [], account: address });
    setSignOpen(true);
  };

  const resumeSigning = async () => {
    if (!address || !order || draftSigning !== "ready" || resuming) return;
    const target = { action: "create" as const, orderId: order.numericId };
    setError(null);
    setResuming(true);
    try {
      const creation = parseCreationSigning(readCreationSigningSnapshot(address, order.numericId));
      if (!creation || creation.confirmed) {
        throw new Error("This draft can no longer be signed. Check its current status.");
      }
      if (!publicClient) throw new Error("Could not connect to Polygon. Try again in a moment.");
      const current = await getOrderById(order.numericId);
      if (
        current?.status !== "draft" ||
        current.order_hash?.toLowerCase() !== creation.orderHash.toLowerCase() ||
        new Date(current.end_time).getTime() <= Date.now()
      ) {
        void refreshOrders();
        throw new Error("This draft has changed or expired. Check its current status.");
      }

      const [authorized, allowance] = await Promise.all([
        publicClient.readContract({
          address: COMPOSABLE_COW,
          abi: AUTHORIZATION_ABI,
          functionName: "singleOrders",
          args: [order.owner, creation.orderHash],
        }),
        order.ownerType === "cowshed"
          ? publicClient.readContract({
              address: order.sellToken,
              abi: erc20Abi,
              functionName: "allowance",
              args: [address, COMPOSABLE_COW_POLLER],
            })
          : null,
      ]);
      if (authorized) {
        confirmCreationSigning(address, target);
        void refreshOrders();
        return;
      }

      const setup = creation.calls.at(-1);
      const calls =
        allowance !== null && setup
          ? resumeCowShedCalls(
              setup,
              order.sellToken,
              order.sellSymbol,
              order.sellAmountWei,
              allowance
            )
          : order.ownerType === "safe"
            ? await resumeSafeCalls(publicClient, order.owner, creation.calls)
            : creation.calls;
      setSigning({
        action: "create",
        calls: readPendingTx(address, target) ? [] : calls,
        account: address,
      });
      setSignOpen(true);
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't resume signing. Try again in a moment."));
    } finally {
      setResuming(false);
    }
  };

  // The refund is read from the chain right before building the removal. Funds the poller pulls
  // after that stay in the shed and show up as withdrawable once the order is removed.
  const buildRemoval = async (orderHash: Hex, account: Address): Promise<TxCall[]> => {
    if (order?.ownerType !== "cowshed") return removeOrderCalls(orderHash);
    // A withdrawal of this token may still execute: refunding too could pay the same funds twice.
    const withdrawing = readPendingTx(account, { action: "withdraw", token: order.sellToken });
    const refund = withdrawing ? 0n : await shedFunds.freshRefundOnRemoval(order);
    return removeOrderCalls(orderHash, { account, sellToken: order.sellToken, refund });
  };

  const openCancelSigning = async (orderHash: Hex) => {
    if (!address) return;
    setSigning({
      action: "cancel",
      calls: await buildRemoval(orderHash, address),
      account: address,
    });
    setSignOpen(true);
  };

  const applyOutcome = async (outcome: CancelOutcome) => {
    switch (outcome.kind) {
      case "remove_on_chain":
        await openCancelSigning(outcome.orderHash);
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

  const onConfirmed = async () => {
    if (!order) return;
    if (signing?.action === "create") {
      closeSignModal();
      void refreshOrders();
      return;
    }
    setRemovedOnChain(true);
    void shedFunds.refetch();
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

  const summaries: Record<OrderTxAction, ReactNode> = {
    create: <>Create your swap</>,
    cancel: cancelSummary,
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
    pending: pending || removedOnChain,
    pendingTx,
    checkStatus,
    draftSigning,
    resumeSigning,
    resuming,
    error,
    notice,
    modalProps,
  };
}
