import type { Address, Hash, Hex } from "viem";

/** One call of a wallet batch (EIP-5792 `Call` shape). */
export type TxCall = {
  to: Address;
  data?: Hex;
  value?: bigint;
  /** Shown while a wallet that can't batch steps through the calls one by one. */
  label?: string;
};

/** Transaction as serialised by the API (`value` is a decimal wei string). */
export interface ApiTxCall {
  to: Address;
  data: Hex;
  value: string;
}

export function toTxCall(tx: ApiTxCall, label?: string): TxCall {
  return { to: tx.to, data: tx.data, value: BigInt(tx.value), label };
}

/** Progress through a multi-transaction flow (1-based). */
export interface TxStep {
  index: number;
  total: number;
  label?: string;
}

/**
 * State of a signing flow rendered by `TxSignModal`. Safe-only phases carry the
 * SafeTx hash (multisig proposal tracking); EOA flows report `step` instead.
 */
export type TxFlowPhase =
  | { phase: "idle" }
  | { phase: "wallet"; step?: TxStep }
  | { phase: "rejected"; message: string }
  | { phase: "proposed"; safeTxHash: Hash }
  | { phase: "awaitingSignatures"; safeTxHash: Hash; have: number; need: number }
  | { phase: "awaitingExecution"; safeTxHash?: Hash; step?: TxStep }
  | { phase: "success"; onChainHash: Hash; safeTxHash?: Hash }
  | { phase: "reverted"; onChainHash: Hash; safeTxHash?: Hash }
  | { phase: "replaced"; safeTxHash: Hash }
  | { phase: "error"; message: string };

export interface TxFlow {
  state: TxFlowPhase;
  send: (calls: TxCall[]) => Promise<void>;
  reset: () => void;
}
