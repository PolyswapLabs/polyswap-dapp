"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { Address } from "viem";
import {
  readPendingTxSnapshot,
  subscribePendingTxs,
  validPendingTx,
  type PendingTx,
  type PendingTxAction,
} from "@/client/pendingTx";

/** An account's pending transaction for an order action, kept in sync with storage. */
export function usePendingTx(
  address: Address | undefined,
  orderId: number | undefined,
  action: PendingTxAction
): PendingTx | null {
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
