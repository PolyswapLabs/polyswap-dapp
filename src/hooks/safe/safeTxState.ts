import type { Hash } from "viem";
import type { SafeMultisigTxResponse, SafeTxStatus } from "@/client/safe/types";
import { toFailurePhase as toTxFailurePhase } from "@/client/tx";

/** EIP-5792: the batch was not included onchain and the wallet will not retry it. */
const CALLS_STATUS_CANCELLED_OFFCHAIN = 400;

export type SafeSignPhase =
  | { phase: "idle" }
  | { phase: "wallet" } // popup open, awaiting user signature
  | { phase: "rejected"; message: string }
  | { phase: "wrongNetwork" }
  | { phase: "proposed"; safeTxHash: Hash }
  | { phase: "awaitingSignatures"; safeTxHash: Hash; have: number; need: number }
  | { phase: "awaitingExecution"; safeTxHash: Hash }
  | { phase: "success"; safeTxHash: Hash; onChainHash: Hash }
  | { phase: "reverted"; safeTxHash: Hash; onChainHash: Hash }
  | { phase: "error"; message: string }
  | { phase: "stalled"; signatures?: { have: number; need: number } };

type CallsStatus = {
  status: "pending" | "success" | "failure" | undefined;
  statusCode?: number;
  receipts?: ReadonlyArray<{ transactionHash: Hash }>;
};

type MultisigTxProgress = Pick<
  SafeMultisigTxResponse,
  "isExecuted" | "isSuccessful" | "transactionHash" | "confirmations" | "confirmationsRequired"
>;

type SafeTxCall = Pick<SafeMultisigTxResponse, "to" | "value" | "data" | "operation">;

export function toFailurePhase(err: unknown): SafeSignPhase {
  return toTxFailurePhase(err, "You rejected the request in Safe");
}

/**
 * viem buckets EIP-5792 codes into pending (100), success (200) and failure
 * (300-600). Returns null when there is nothing new to report yet.
 */
export function callsStatusToSafeTxStatus(callsStatus: CallsStatus): SafeTxStatus | null {
  const onChainHash = callsStatus.receipts?.[0]?.transactionHash;
  switch (callsStatus.status) {
    case "pending":
      return { kind: "awaitingExecution" };
    case "success":
      return onChainHash ? { kind: "executed", onChainHash } : null;
    case "failure":
      if (onChainHash) return { kind: "reverted", onChainHash };
      // Surfaced as a plain error so the modal offers a retry.
      if (callsStatus.statusCode === CALLS_STATUS_CANCELLED_OFFCHAIN) {
        return { kind: "error", error: new Error("The wallet cancelled the request.") };
      }
      return {
        kind: "error",
        error: new Error(`Transaction failed (status ${callsStatus.statusCode ?? "unknown"}).`),
      };
    default:
      return null;
  }
}

/**
 * Returns null while the service reports an execution whose outcome it has not
 * indexed yet.
 *
 * A pending tx is never reported as replaced from a nonce comparison alone:
 * Safe-via-WC may rebuild the SafeTx before execution, which changes the hash
 * the service indexes. `outcomeAtUsedNonce` compares the calls instead.
 */
export function multisigTxToSafeTxStatus(tx: MultisigTxProgress): SafeTxStatus | null {
  if (tx.isExecuted) {
    if (!tx.transactionHash || tx.isSuccessful === null) return null;
    return { kind: tx.isSuccessful ? "executed" : "reverted", onChainHash: tx.transactionHash };
  }
  const have = (tx.confirmations ?? []).length;
  const need = tx.confirmationsRequired;
  return have >= need ? { kind: "awaitingExecution" } : { kind: "awaitingSignatures", have, need };
}

/**
 * Outcome of a proposal whose nonce the Safe has already used without executing it under the
 * proposal's own hash. Safe-via-WC can rebuild a SafeTx before executing it (new hash, same
 * calls), so a transaction executed at that nonce with the same calls means the proposal ran;
 * different calls mean it was rejected or replaced. Null while the service hasn't indexed it.
 */
export function outcomeAtUsedNonce(
  proposal: SafeTxCall,
  executed: (SafeTxCall & MultisigTxProgress) | null
): SafeTxStatus | null {
  if (!executed) return null;
  const sameCalls =
    executed.to.toLowerCase() === proposal.to.toLowerCase() &&
    BigInt(executed.value) === BigInt(proposal.value) &&
    (executed.data ?? "0x").toLowerCase() === (proposal.data ?? "0x").toLowerCase() &&
    executed.operation === proposal.operation;
  return sameCalls ? multisigTxToSafeTxStatus(executed) : { kind: "replaced" };
}

export type TrackedSafeTxStatus = { hash: Hash; status: SafeTxStatus };

const IDLE_STATUS: SafeTxStatus = { kind: "idle" };

/** A status only applies to the transaction it was observed for. */
export function statusForHash(
  tracked: TrackedSafeTxStatus | null,
  safeTxHash: Hash | undefined
): SafeTxStatus {
  return tracked && tracked.hash === safeTxHash ? tracked.status : IDLE_STATUS;
}
