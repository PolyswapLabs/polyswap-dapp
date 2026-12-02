"use client";

import { useCallback, useEffect, useRef } from "react";
import type { TxCall, TxFlow } from "@/client/tx";

/**
 * Wraps a transaction flow (Safe or EOA) with the modal's lifecycle: a guard against
 * sending twice, a check on an already pending transaction as soon as the modal opens,
 * and a reset once a finished flow is closed.
 */
export function useTxSignModalFlow(
  { state, send, reset, hasPending, forget }: TxFlow,
  calls: TxCall[],
  open: boolean,
  creationLock?: string
) {
  // React state is not a synchronous mutex: two clicks can observe the same
  // state before the component renders again. Keep an imperative guard so the
  // transaction cannot be requested twice.
  const actionInFlightRef = useRef(false);

  // On modal close: clean up state ONLY for terminal phases. A stalled or in-flight
  // transaction stays saved, so reopening the modal checks on it again.
  useEffect(() => {
    if (
      !open &&
      (state.phase === "success" ||
        state.phase === "reverted" ||
        state.phase === "rejected" ||
        state.phase === "error")
    ) {
      reset();
      actionInFlightRef.current = false;
    }
  }, [open, state.phase, reset]);

  const startTransaction = useCallback(async () => {
    if (actionInFlightRef.current) return;

    actionInFlightRef.current = true;
    try {
      if (creationLock && navigator.locks) {
        // A second tab should never request the same wallet signature while the first is running.
        await navigator.locks.request(creationLock, { ifAvailable: true }, async (lock) => {
          if (lock) await send(calls);
        });
      } else {
        await send(calls);
      }
    } finally {
      actionInFlightRef.current = false;
    }
  }, [send, calls, creationLock]);

  // A transaction is already pending for this action: check on it instead of asking to sign.
  useEffect(() => {
    if (open && hasPending && state.phase === "idle") void startTransaction();
  }, [open, hasPending, state.phase, startTransaction]);

  return { state, startTransaction, hasPending, forget };
}
