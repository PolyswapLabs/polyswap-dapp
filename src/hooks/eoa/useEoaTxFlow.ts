"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { useConfig, useSendCalls, useSendTransaction } from "wagmi";
import { getAccount, getPublicClient, waitForCallsStatus } from "wagmi/actions";
import { polygon } from "wagmi/chains";
import { useWalletAccount } from "@/hooks/useWalletAccount";
import { usePendingTx } from "@/hooks/usePendingTx";
import {
  clearPendingTx,
  confirmCreationSigning,
  parseCreationSigning,
  pendingTxTargetFromKey,
  pendingTxTargetKey,
  readPendingTx,
  readCreationSigningSnapshot,
  writePendingTx,
  type PendingTx,
  type PendingTxTarget,
} from "@/client/pendingTx";
import {
  NO_LONGER_TRACKED,
  TRACKING_WINDOW_MS,
  assertPolygonSigner,
  toFailurePhase,
  waitForTransaction,
  type TxCall,
  type TxFlow,
  type TxFlowPhase,
  type TxStep,
} from "@/client/tx";

const DROPPED =
  "Another transaction from your wallet took this one's place, so it never ran. Try again to send it.";
const REPLACED =
  "The transaction was cancelled or replaced in your wallet, so it never ran. Try again to send it.";
const NOT_EXECUTED = "The wallet did not execute the transaction.";

function stepOf(calls: TxCall[], i: number): TxStep | undefined {
  return calls.length > 1
    ? { index: i + 1, total: calls.length, label: calls[i]?.label }
    : undefined;
}

/**
 * Sends an order action's calls from a regular wallet: one atomic EIP-5792 batch when the
 * wallet supports it, otherwise one transaction per call, each awaited before the next.
 *
 * Every sent transaction is saved (see `pendingTx`) until its outcome is certain, and `send`
 * waits on a saved one instead of sending the action again. Each wait is bounded: past the
 * tracking window the flow reports `stalled` and the user checks again later.
 *
 * Calls go out only from `account`, the wallet they were prepared for: switching accounts
 * mid-flow stops before the next wallet request instead of sending from the wrong one.
 */
export function useEoaTxFlow(targetArg: PendingTxTarget, account: Address): TxFlow {
  // Stable across renders whatever the caller passes: effects and callbacks depend on it.
  const targetKey = pendingTxTargetKey(targetArg);
  const target = useMemo(() => pendingTxTargetFromKey(targetKey), [targetKey]);
  const config = useConfig();
  const { supports5792 } = useWalletAccount();
  const pendingTx = usePendingTx(account, target);
  const { sendCallsAsync } = useSendCalls();
  const { sendTransactionAsync } = useSendTransaction();
  const [state, setState] = useState<TxFlowPhase>({ phase: "idle" });
  // Wallet requests must be strictly serial (double clicks, concurrent retries).
  const sendingRef = useRef(false);
  // Calls already mined in this session, so a retry resumes after them (e.g. an approval).
  const minedRef = useRef(0);
  // The calls in progress: a flow resumed from a saved record has no calls of its own.
  const callsRef = useRef<TxCall[]>([]);
  // Set once a transaction stalled: its record vanishing later never means "send it again".
  const stalledRef = useRef(false);

  const publicClient = useCallback(() => {
    const client = getPublicClient(config, { chainId: polygon.id });
    if (!client) throw new Error("No Polygon RPC client is configured.");
    return client;
  }, [config]);

  // Read at request time: the user may switch accounts or networks between steps.
  const ensureSigner = useCallback(
    () => assertPolygonSigner(getAccount(config), account),
    [config, account]
  );

  const save = useCallback(
    (from: Address, calls: TxCall[], step: number, ref: PendingTx["ref"], ts = Date.now()) =>
      writePendingTx({ ...target, account: from, calls, step, ref, ts }),
    [target]
  );

  /** Waits on a batch; with no `saved` record, sends calls[start..] as one first. */
  const runBatch = useCallback(
    async (from: Address, calls: TxCall[], start: number, saved: PendingTx | null) => {
      let id = saved?.ref.kind === "batch" ? saved.ref.id : undefined;
      if (!id) {
        ensureSigner();
        setState({ phase: "wallet" });
        ({ id } = await sendCallsAsync({
          account: from,
          chainId: polygon.id,
          calls: calls.slice(start).map(({ to, data, value }) => ({ to, data, value })),
          // Approval and setup must land together: a partial batch can't be retried safely.
          forceAtomic: true,
        }));
        save(from, calls, start, { kind: "batch", id });
      }
      setState({ phase: "awaitingExecution" });
      const result = await waitForCallsStatus(config, { id, timeout: TRACKING_WINDOW_MS }).catch(
        () => null
      );
      // A timeout, or a wallet that can't report on the batch right now: it may still execute.
      if (!result || result.status === "pending") {
        stalledRef.current = true;
        setState({ phase: "stalled" });
        return;
      }
      const onChainHash = result.receipts?.at(-1)?.transactionHash;
      if (onChainHash && result.status === "success") confirmCreationSigning(from, target);
      clearPendingTx(from, target);
      stalledRef.current = false;
      if (!onChainHash) {
        setState({ phase: "error", message: NOT_EXECUTED });
      } else if (result.status === "success") {
        minedRef.current = calls.length;
        setState({ phase: "success", onChainHash });
      } else {
        setState({ phase: "reverted", onChainHash });
      }
    },
    [config, ensureSigner, sendCallsAsync, save, target]
  );

  /** Sends calls[start..] one by one; the first one is waited on, not sent, when `saved`. */
  const runOneByOne = useCallback(
    async (from: Address, calls: TxCall[], start: number, saved: PendingTx | null) => {
      const client = publicClient();
      for (let i = start; i < calls.length; i++) {
        const call = calls[i];
        if (!call) return;
        const step = stepOf(calls, i);
        let sent = i === start && saved?.ref.kind === "tx" ? saved.ref : undefined;
        const ts = i === start && saved ? saved.ts : Date.now();
        if (!sent) {
          ensureSigner();
          setState({ phase: "wallet", step });
          const { to, data, value } = call;
          const hash = await sendTransactionAsync({
            account: from,
            chainId: polygon.id,
            to,
            data,
            value,
          });
          sent = { kind: "tx", hash };
          save(from, calls, i, sent, ts);
          // Record the hash first so a reload during the nonce lookup can still track it.
          const nonce = await client.getTransaction({ hash }).then(
            (tx) => tx.nonce,
            () => undefined
          );
          if (nonce !== undefined) {
            sent = { kind: "tx", hash, nonce };
            save(from, calls, i, sent, ts);
          }
        }
        setState({ phase: "awaitingExecution", step });
        const outcome = await waitForTransaction(
          client,
          { hash: sent.hash, from, nonce: sent.nonce },
          TRACKING_WINDOW_MS
        );
        if (outcome.kind === "pending") {
          if (outcome.nonce !== sent.nonce) {
            save(from, calls, i, { ...sent, nonce: outcome.nonce }, ts);
          }
          stalledRef.current = true;
          setState({ phase: "stalled", step });
          return;
        }
        const isFinalCall = i === calls.length - 1;
        if (isFinalCall && outcome.kind === "mined" && outcome.receipt.status === "success") {
          confirmCreationSigning(from, target);
        }
        clearPendingTx(from, target);
        stalledRef.current = false;
        minedRef.current = i;
        if (outcome.kind === "dropped" || outcome.kind === "replaced") {
          setState({ phase: "error", message: outcome.kind === "dropped" ? DROPPED : REPLACED });
          return;
        }
        // A speed-up mines under a new hash: report the one that actually executed.
        const onChainHash = outcome.receipt.transactionHash;
        if (outcome.receipt.status !== "success") {
          setState({ phase: "reverted", onChainHash });
          return;
        }
        minedRef.current = i + 1;
        if (isFinalCall) setState({ phase: "success", onChainHash });
        if (saved && target.action === "create" && !isFinalCall) {
          // Checking an approval after a reload must never open another wallet request by itself.
          setState({ phase: "awaitingNextSignature", step: stepOf(calls, i + 1) });
          return;
        }
      }
    },
    [publicClient, ensureSigner, sendTransactionAsync, save, target]
  );

  const send = useCallback(
    async (calls: TxCall[]) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      try {
        const saved = readPendingTx(account, target);
        if (target.action === "create" && !saved) {
          if (calls.length === 0) return;
          if (
            parseCreationSigning(readCreationSigningSnapshot(account, target.orderId))?.confirmed
          ) {
            setState({ phase: "error", message: "This swap has already been confirmed on-chain." });
            return;
          }
        }
        if (!saved && stalledRef.current) {
          setState({ phase: "error", message: NO_LONGER_TRACKED });
          return;
        }
        const plan = saved?.calls ?? (calls.length > 0 ? calls : callsRef.current);
        callsRef.current = plan;
        if (saved) {
          await (saved.ref.kind === "batch"
            ? runBatch(account, plan, saved.step, saved)
            : runOneByOne(account, plan, saved.step, saved));
          return;
        }
        const start = minedRef.current;
        await (supports5792 && plan.length - start > 1
          ? runBatch(account, plan, start, null)
          : runOneByOne(account, plan, start, null));
      } catch (e) {
        if (readPendingTx(account, target)) {
          stalledRef.current = true;
          setState({ phase: "stalled" });
        } else {
          setState(toFailurePhase(e, "You rejected the request in your wallet"));
        }
      } finally {
        sendingRef.current = false;
      }
    },
    [account, target, supports5792, runBatch, runOneByOne]
  );

  const forget = useCallback(() => {
    clearPendingTx(account, target);
    stalledRef.current = false;
    setState({ phase: "idle" });
  }, [account, target]);

  const reset = useCallback(() => {
    minedRef.current = 0;
    stalledRef.current = false;
    setState({ phase: "idle" });
  }, []);

  return { state, send, hasPending: Boolean(pendingTx), forget, reset };
}
