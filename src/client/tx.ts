import type { Address, Hash, Hex } from "viem";
import type { ApiTxCall } from "@/backend/interfaces/PolyswapOrder";
import { isUserRejection } from "@/utils/errors";

/** One call of a wallet batch (EIP-5792 `Call` shape). */
export type TxCall = {
  to: Address;
  data?: Hex;
  value?: bigint;
  /** Shown while a wallet that can't batch steps through the calls one by one. */
  label?: string;
};

/** Converts an API transaction; an empty `value` means zero. */
export function toTxCall(tx: ApiTxCall, label?: string): TxCall {
  const call: TxCall = { to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n };
  return label ? { ...call, label } : call;
}

/** Progress through a flow sending one transaction per call (1-based). */
export interface TxStep {
  index: number;
  total: number;
  label?: string;
}

/**
 * State of a signing flow rendered by `TxSignModal`. Safe flows go through the multisig
 * phases (`proposed`, `awaitingSignatures`); EOA flows report a `step` instead.
 */
export type TxFlowPhase =
  | { phase: "idle" }
  | { phase: "wallet"; step?: TxStep }
  | { phase: "rejected"; message: string }
  | { phase: "proposed"; safeTxHash: Hash }
  | { phase: "awaitingSignatures"; safeTxHash: Hash; have: number; need: number }
  | { phase: "awaitingExecution"; step?: TxStep }
  | { phase: "success"; onChainHash: Hash }
  | { phase: "reverted"; onChainHash: Hash }
  | { phase: "error"; message: string };

export interface TxFlow {
  state: TxFlowPhase;
  send: (calls: TxCall[]) => Promise<void>;
  reset: () => void;
}

export function toFailurePhase(
  err: unknown,
  rejectedMessage: string
): Extract<TxFlowPhase, { phase: "rejected" | "error" }> {
  if (isUserRejection(err)) return { phase: "rejected", message: rejectedMessage };
  return {
    phase: "error",
    message: (err as { message?: string } | null)?.message ?? "Unknown error",
  };
}
