"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useAccount } from "wagmi";
import {
  readPendingTxSnapshot,
  subscribePendingTxs,
  validPendingTx,
  type PendingTx,
  type PendingTxAction,
} from "@/client/pendingTx";

/** The connected account's pending transaction for an order action, kept in sync with storage. */
export function usePendingTx(
  orderId: number | undefined,
  action: PendingTxAction
): PendingTx | null {
  const { address } = useAccount();
  const raw = useSyncExternalStore(
    subscribePendingTxs,
    () =>
      address && orderId !== undefined ? readPendingTxSnapshot(address, { orderId, action }) : null,
    () => null
  );
  return useMemo(
    () => (orderId === undefined ? null : validPendingTx(raw, { orderId, action })),
    [raw, orderId, action]
  );
}
