"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { Address } from "viem";
import {
  parseCreationSigning,
  pendingTxTargetFromKey,
  pendingTxTargetKey,
  readPendingTxSnapshot,
  readCreationSigningSnapshot,
  subscribePendingTxs,
  validPendingTx,
  type PendingTx,
  type PendingTxTarget,
} from "@/client/pendingTx";

export function useCreationSigning(address: Address | undefined, orderId: number | undefined) {
  const raw = useSyncExternalStore(
    subscribePendingTxs,
    () => (address && orderId !== undefined ? readCreationSigningSnapshot(address, orderId) : null),
    () => null
  );
  return useMemo(() => parseCreationSigning(raw), [raw]);
}

/** An account's pending transaction for `target`, kept in sync with storage. */
export function usePendingTx(
  address: Address | undefined,
  target: PendingTxTarget | null
): PendingTx | null {
  const key = target ? pendingTxTargetKey(target) : null;
  const raw = useSyncExternalStore(
    subscribePendingTxs,
    () => (address && key ? readPendingTxSnapshot(address, pendingTxTargetFromKey(key)) : null),
    () => null
  );
  return useMemo(
    () => (key === null ? null : validPendingTx(raw, pendingTxTargetFromKey(key))),
    [raw, key]
  );
}

/** The keys (`pendingTxTargetKey`) of the targets that have a pending transaction. */
export function usePendingTxKeys(
  address: Address | undefined,
  targets: readonly PendingTxTarget[]
): ReadonlySet<string> {
  const keys = targets.map(pendingTxTargetKey);
  // One string per state of the watched records: stable between writes, as the store requires.
  const snapshot = useSyncExternalStore(
    subscribePendingTxs,
    () =>
      address
        ? keys
            .map(
              (key) => `${key}=${readPendingTxSnapshot(address, pendingTxTargetFromKey(key)) ?? ""}`
            )
            .join("\n")
        : "",
    () => ""
  );
  return useMemo(() => {
    const pending = new Set<string>();
    for (const line of snapshot ? snapshot.split("\n") : []) {
      const at = line.indexOf("=");
      const key = line.slice(0, at);
      const raw = line.slice(at + 1);
      if (raw && validPendingTx(raw, pendingTxTargetFromKey(key))) pending.add(key);
    }
    return pending;
  }, [snapshot]);
}
