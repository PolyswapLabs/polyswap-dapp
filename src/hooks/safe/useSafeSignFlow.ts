"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConfig, useSendCalls, useSendTransaction } from "wagmi";
import { getAccount } from "wagmi/actions";
import { polygon } from "wagmi/chains";
import type { Address, Hash } from "viem";
import { useWalletAccount } from "@/hooks/useWalletAccount";
import { usePendingTx } from "@/hooks/usePendingTx";
import { useSafeTransaction } from "./useSafeTransaction";
import { toFailurePhase, type SafeSignPhase } from "./safeTxState";
import { encodeMultiSend } from "@/client/safe/multiSend";
import {
  clearPendingTx,
  confirmCreationSigning,
  parseCreationSigning,
  readCreationSigningSnapshot,
  pendingTxTargetFromKey,
  pendingTxTargetKey,
  readPendingTx,
  writePendingTx,
  type PendingTxTarget,
} from "@/client/pendingTx";
import {
  NO_LONGER_TRACKED,
  TRACKING_WINDOW_MS,
  assertPolygonSigner,
  type TxCall,
  type TxFlow,
} from "@/client/tx";

const REPLACED =
  "The Safe executed another transaction in this one's place (it was rejected or replaced), so it never ran. Try again to propose it.";

/** Phases in which the proposal is out of the wallet and being tracked. */
function isInFlight(state: SafeSignPhase): boolean {
  return (
    state.phase === "proposed" ||
    state.phase === "awaitingSignatures" ||
    state.phase === "awaitingExecution"
  );
}

/**
 * Proposes an order action's calls as one Safe transaction and tracks it through signatures and
 * execution. The proposal is saved (see `pendingTx`) until its outcome is certain, and `send`
 * tracks a saved one instead of proposing the action again. Each check is bounded by the
 * tracking window, after which the flow reports `stalled`.
 *
 * Proposals go out only from `safeAddress`, the Safe the calls were prepared for.
 */
export function useSafeSignFlow(targetArg: PendingTxTarget, safeAddress: Address): TxFlow {
  // Stable across renders whatever the caller passes: effects and callbacks depend on it.
  const targetKey = pendingTxTargetKey(targetArg);
  const target = useMemo(() => pendingTxTargetFromKey(targetKey), [targetKey]);
  const config = useConfig();
  const { supports5792 } = useWalletAccount();
  const pendingTx = usePendingTx(safeAddress, target);
  const [state, setState] = useState<SafeSignPhase>({ phase: "idle" });
  const [tracking, setTracking] = useState(false);
  // Wallet requests must be strictly serial. This also protects callers other
  // than TxSignModal from double clicks or concurrent send() calls.
  const sendingRef = useRef(false);
  // Set once a proposal stalled: its record vanishing later never means "propose it again".
  const stalledRef = useRef(false);

  const saved = pendingTx?.ref.kind === "safe" ? pendingTx.ref : null;
  const safeTxHash = saved?.safeTxHash;

  const { sendCallsAsync } = useSendCalls();
  const { sendTransactionAsync } = useSendTransaction();

  const submitSafeCalls = useCallback(
    async (calls: TxCall[]): Promise<{ safeTxHash: Hash; via: "5792" | "safetx" }> => {
      // Read at request time: the account or network may have changed since review.
      assertPolygonSigner(getAccount(config), safeAddress);
      if (supports5792) {
        const { id } = await sendCallsAsync({
          account: safeAddress,
          chainId: polygon.id,
          forceAtomic: calls.length > 1,
          calls: calls.map(({ to, data, value }) => ({ to, data, value })),
        });
        return { safeTxHash: id as Hash, via: "5792" };
      }
      // Pre-EIP-5792 wallet: several calls are packed via MultiSendCallOnly so
      // they remain a single Safe transaction (single signature). It is invoked
      // via CALL, which is why this works even though Safe normally uses
      // DELEGATECALL for the standard MultiSend.
      const single = calls.length === 1 ? calls[0] : undefined;
      const { to, data, value } = single ?? encodeMultiSend(calls);
      const safeTxHash = await sendTransactionAsync({
        account: safeAddress,
        chainId: polygon.id,
        to,
        data,
        value,
      });
      return { safeTxHash, via: "safetx" };
    },
    [config, safeAddress, supports5792, sendCallsAsync, sendTransactionAsync]
  );

  const send = useCallback(
    async (calls: TxCall[]) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      try {
        const existing = readPendingTx(safeAddress, target);
        if (!existing && stalledRef.current) {
          setState({ phase: "error", message: NO_LONGER_TRACKED });
          return;
        }
        if (existing?.ref.kind === "safe") {
          setState({ phase: "proposed", safeTxHash: existing.ref.safeTxHash });
          setTracking(true);
          return;
        }
        if (target.action === "create") {
          if (calls.length === 0) return;
          if (
            parseCreationSigning(readCreationSigningSnapshot(safeAddress, target.orderId))
              ?.confirmed
          ) {
            setState({ phase: "error", message: "This swap has already been confirmed on-chain." });
            return;
          }
        }
        setState({ phase: "wallet" });
        const proposal = await submitSafeCalls(calls);
        writePendingTx({
          ...target,
          account: safeAddress,
          ref: { kind: "safe", ...proposal },
          step: 0,
          calls,
          ts: Date.now(),
        });
        setState({ phase: "proposed", safeTxHash: proposal.safeTxHash });
        setTracking(true);
      } catch (err) {
        setState(toFailurePhase(err));
      } finally {
        sendingRef.current = false;
      }
    },
    [safeAddress, target, submitSafeCalls]
  );

  const txStatus = useSafeTransaction({
    safeTxHash,
    safeAddress,
    use5792: saved?.via === "5792",
    enabled: tracking,
  });

  // Each check lasts one tracking window; past it the proposal is reported stalled.
  useEffect(() => {
    if (!tracking) return;
    const timer = setTimeout(() => {
      setTracking(false);
      stalledRef.current = true;
      setState((prev) =>
        isInFlight(prev)
          ? {
              phase: "stalled",
              signatures:
                prev.phase === "awaitingSignatures"
                  ? { have: prev.have, need: prev.need }
                  : undefined,
            }
          : prev
      );
    }, TRACKING_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [tracking]);

  // Bridge txStatus → flow phase. An outcome that is certain clears the saved proposal.
  useEffect(() => {
    if (!tracking || !safeTxHash) return;
    const settle = () => {
      clearPendingTx(safeAddress, target);
      stalledRef.current = false;
      setTracking(false);
    };
    switch (txStatus.kind) {
      case "awaitingSignatures":
        setState({
          phase: "awaitingSignatures",
          safeTxHash,
          have: txStatus.have,
          need: txStatus.need,
        });
        break;
      case "awaitingExecution":
        setState({ phase: "awaitingExecution", safeTxHash });
        break;
      case "executed":
        confirmCreationSigning(safeAddress, target);
        settle();
        setState({ phase: "success", safeTxHash, onChainHash: txStatus.onChainHash });
        break;
      case "reverted":
        settle();
        setState({ phase: "reverted", safeTxHash, onChainHash: txStatus.onChainHash });
        break;
      case "replaced":
        settle();
        setState({ phase: "error", message: REPLACED });
        break;
      case "error":
        // Only reported for a batch the wallet says it will not execute.
        settle();
        setState({ phase: "error", message: txStatus.error.message });
        break;
      // "idle" doesn't transition
    }
  }, [txStatus, tracking, safeTxHash, safeAddress, target]);

  const forget = useCallback(() => {
    clearPendingTx(safeAddress, target);
    stalledRef.current = false;
    setTracking(false);
    setState({ phase: "idle" });
  }, [safeAddress, target]);

  const reset = useCallback(() => {
    stalledRef.current = false;
    setTracking(false);
    setState({ phase: "idle" });
  }, []);

  return { state, send, hasPending: Boolean(saved), forget, reset };
}
