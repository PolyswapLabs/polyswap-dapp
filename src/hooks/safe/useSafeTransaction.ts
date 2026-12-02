"use client";

import { useCallback, useEffect, useState } from "react";
import { parseAbi, parseAbiItem, type Address, type Hash } from "viem";
import { usePublicClient, useWaitForCallsStatus } from "wagmi";
import {
  fetchExecutedAtNonce,
  fetchMultisigTransaction,
  type FetchResult,
} from "@/client/api/safeTxService";
import type { SafeTxStatus } from "@/client/safe/types";
import { TRACKING_WINDOW_MS } from "@/client/tx";
import {
  callsStatusToSafeTxStatus,
  multisigTxToSafeTxStatus,
  outcomeAtUsedNonce,
  statusForHash,
  type TrackedSafeTxStatus,
} from "./safeTxState";

const POLL_INTERVAL_MS = 4_000;
const NOT_FOUND_GRACE_MS = 30_000; // Safe indexer lag tolerance

const safeNonceAbi = parseAbi(["function nonce() view returns (uint256)"]);

type StatusListener = (status: SafeTxStatus) => void;

type PublicClient = NonNullable<ReturnType<typeof usePublicClient>>;

function useCallsStatus(id: Hash | undefined, enabled: boolean, onStatus: StatusListener) {
  const { data: callsStatus } = useWaitForCallsStatus({
    id,
    pollingInterval: POLL_INTERVAL_MS,
    // Tracking is bounded by the caller's window, not by viem's 60s default.
    timeout: TRACKING_WINDOW_MS,
    query: { enabled: enabled && Boolean(id) },
  });

  useEffect(() => {
    if (!enabled || !callsStatus) return;
    const status = callsStatusToSafeTxStatus(callsStatus);
    if (status) onStatus(status);
  }, [enabled, callsStatus, onStatus]);
}

/** ExecutionSuccess / ExecutionFailure emit an indexed txHash equal to the safeTxHash. */
function watchSafeExecution(
  publicClient: PublicClient,
  safeAddress: Address,
  safeTxHash: Hash,
  onStatus: StatusListener
) {
  return publicClient.watchEvent({
    address: safeAddress,
    events: [
      parseAbiItem("event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)"),
      parseAbiItem("event ExecutionFailure(bytes32 indexed txHash, uint256 payment)"),
    ],
    onLogs: (logs) => {
      const log = logs.find(
        (l) =>
          (l as { args?: { txHash?: string } }).args?.txHash?.toLowerCase() ===
          safeTxHash.toLowerCase()
      );
      if (!log) return;
      onStatus({
        kind: log.eventName === "ExecutionSuccess" ? "executed" : "reverted",
        onChainHash: log.transactionHash!,
      });
    },
  });
}

function toFetchFailure(e: unknown): FetchResult {
  return { kind: "error", error: e instanceof Error ? e : new Error(String(e)) };
}

function isTerminal(status: SafeTxStatus | null): boolean {
  return status?.kind === "executed" || status?.kind === "reverted" || status?.kind === "replaced";
}

/**
 * Once the Safe's nonce has moved past an unexecuted proposal, what ran at that nonce: the
 * proposal itself (rebuilt under another hash) or something else. Null while unknown.
 */
async function checkUsedNonce(
  publicClient: PublicClient,
  safeAddress: Address,
  proposal: Parameters<typeof outcomeAtUsedNonce>[0] & { nonce: number },
  signal: AbortSignal
): Promise<SafeTxStatus | null> {
  const safeNonce = await publicClient
    .readContract({ address: safeAddress, abi: safeNonceAbi, functionName: "nonce" })
    .catch(() => null);
  if (safeNonce === null || safeNonce <= BigInt(proposal.nonce)) return null;
  const executed = await fetchExecutedAtNonce(safeAddress, proposal.nonce, signal);
  return executed.kind === "ok" ? outcomeAtUsedNonce(proposal, executed.tx) : null;
}

/** REST poll of the Safe Transaction Service plus an on-chain event watch, run concurrently. */
function useSafeServicePolling(
  safeTxHash: Hash | undefined,
  safeAddress: Address | undefined,
  enabled: boolean,
  onStatus: StatusListener
) {
  const publicClient = usePublicClient();

  useEffect(() => {
    if (!enabled || !safeTxHash || !safeAddress || !publicClient) return;

    const abort = new AbortController();
    let cancelled = false;
    let pollHandle: ReturnType<typeof setTimeout> | null = null;
    let notFoundSince: number | null = null;

    const report: StatusListener = (status) => {
      if (!cancelled) onStatus(status);
    };
    const unwatch = watchSafeExecution(publicClient, safeAddress, safeTxHash, report);

    const poll = async () => {
      if (cancelled) return;
      const result = await fetchMultisigTransaction(safeTxHash, abort.signal).catch(toFetchFailure);
      if (cancelled) return;

      if (result.kind === "notFound") {
        notFoundSince ??= Date.now();
        // Likely never reached the service. The event watcher stays active and
        // still catches a successful execution.
        if (Date.now() - notFoundSince > NOT_FOUND_GRACE_MS) return;
      } else if (result.kind === "ok") {
        notFoundSince = null;
        const status = multisigTxToSafeTxStatus(result.tx);
        if (status) report(status);
        if (isTerminal(status)) return;
        if (!result.tx.isExecuted) {
          const used = await checkUsedNonce(
            publicClient,
            safeAddress,
            result.tx,
            abort.signal
          ).catch(() => null);
          if (cancelled) return;
          if (used) report(used);
          if (isTerminal(used)) return;
        }
      }
      // result.kind === "error" is transient: don't surface it, just retry.

      pollHandle = setTimeout(poll, POLL_INTERVAL_MS);
    };

    void poll();

    return () => {
      cancelled = true;
      abort.abort();
      if (pollHandle) clearTimeout(pollHandle);
      unwatch();
    };
  }, [enabled, safeTxHash, safeAddress, publicClient, onStatus]);
}

type UseSafeTransactionArgs = {
  safeTxHash: Hash | undefined;
  safeAddress: Address | undefined;
  /** True when the transaction was proposed through EIP-5792 (`wallet_sendCalls`). */
  use5792: boolean;
  /** Tracking runs only while enabled: the flow bounds it to its tracking window. */
  enabled: boolean;
};

/**
 * Tracks a Safe transaction through the Safe Transaction Service and the Safe's execution
 * events, plus the wallet's EIP-5792 status when it was proposed that way.
 */
export function useSafeTransaction({
  safeTxHash,
  safeAddress,
  use5792,
  enabled,
}: UseSafeTransactionArgs): SafeTxStatus {
  const [tracked, setTracked] = useState<TrackedSafeTxStatus | null>(null);
  const report = useCallback<StatusListener>(
    (status) => {
      if (safeTxHash) setTracked({ hash: safeTxHash, status });
    },
    [safeTxHash]
  );
  useCallsStatus(safeTxHash, enabled && use5792, report);
  useSafeServicePolling(safeTxHash, safeAddress, enabled, report);
  return statusForHash(tracked, safeTxHash);
}
