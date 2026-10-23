"use client";

import { useCallback, useRef, useState } from "react";
import { useConfig, useSendCalls, useSendTransaction } from "wagmi";
import { waitForCallsStatus, waitForTransactionReceipt } from "wagmi/actions";
import { polygon } from "wagmi/chains";
import { useSafeAccount } from "@/hooks/safe/useSafeAccount";
import { isUserRejection } from "@/lib/errorMessage";
import type { TxCall, TxFlow, TxFlowPhase } from "@/services/tx";

const CONFIRMATION_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Sends calls from a regular wallet: one atomic EIP-5792 batch when the wallet
 * supports it, otherwise one transaction per call, each awaited before the next.
 * A retry resumes after the calls already mined (e.g. a confirmed approval).
 */
export function useEoaTxFlow(): TxFlow {
  const config = useConfig();
  const { supports5792 } = useSafeAccount();
  const { sendCallsAsync } = useSendCalls();
  const { sendTransactionAsync } = useSendTransaction();
  const [state, setState] = useState<TxFlowPhase>({ phase: "idle" });
  // Wallet requests must be strictly serial (double clicks, concurrent retries).
  const sendingRef = useRef(false);
  const minedRef = useRef(0);

  const send = useCallback(
    async (calls: TxCall[]) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      try {
        const pending = calls.slice(minedRef.current);
        if (supports5792 && pending.length > 1) {
          setState({ phase: "wallet" });
          const { id } = await sendCallsAsync({
            chainId: polygon.id,
            calls: pending.map(({ to, data, value }) => ({ to, data, value })),
          });
          setState({ phase: "awaitingExecution" });
          const { status, receipts } = await waitForCallsStatus(config, {
            id,
            timeout: CONFIRMATION_TIMEOUT_MS,
          });
          const onChainHash = receipts?.at(-1)?.transactionHash;
          if (!onChainHash) {
            setState({ phase: "error", message: "The wallet did not execute the transaction." });
          } else if (status === "success") {
            minedRef.current = calls.length;
            setState({ phase: "success", onChainHash });
          } else {
            setState({ phase: "reverted", onChainHash });
          }
          return;
        }

        for (const [i, { to, data, value, label }] of calls.entries()) {
          if (i < minedRef.current) continue;
          const step = calls.length > 1 ? { index: i + 1, total: calls.length, label } : undefined;
          setState({ phase: "wallet", step });
          const hash = await sendTransactionAsync({ chainId: polygon.id, to, data, value });
          setState({ phase: "awaitingExecution", step });
          const receipt = await waitForTransactionReceipt(config, {
            chainId: polygon.id,
            hash,
            timeout: CONFIRMATION_TIMEOUT_MS,
          });
          if (receipt.status !== "success") {
            setState({ phase: "reverted", onChainHash: hash });
            return;
          }
          minedRef.current = i + 1;
          if (minedRef.current === calls.length) setState({ phase: "success", onChainHash: hash });
        }
      } catch (e) {
        setState(
          isUserRejection(e)
            ? { phase: "rejected", message: "You rejected the request in your wallet" }
            : { phase: "error", message: e instanceof Error ? e.message : "Unknown error" }
        );
      } finally {
        sendingRef.current = false;
      }
    },
    [config, supports5792, sendCallsAsync, sendTransactionAsync]
  );

  const reset = useCallback(() => {
    minedRef.current = 0;
    setState({ phase: "idle" });
  }, []);

  return { state, send, reset };
}
