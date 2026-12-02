import {
  BaseError,
  ChainMismatchError,
  TransactionNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type ReplacementReason,
  type TransactionReceipt,
} from "viem";
import { polygon } from "viem/chains";
import type { ApiTxCall } from "@/backend/interfaces/PolyswapOrder";
import { isUserRejection } from "@/utils/errors";
import { formatAddress } from "@/utils/format";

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
  | { phase: "wrongNetwork" }
  | { phase: "proposed"; safeTxHash: Hash }
  | { phase: "awaitingSignatures"; safeTxHash: Hash; have: number; need: number }
  | { phase: "awaitingExecution"; step?: TxStep }
  | { phase: "awaitingNextSignature"; step?: TxStep }
  | { phase: "success"; onChainHash: Hash }
  | { phase: "reverted"; onChainHash: Hash }
  | { phase: "error"; message: string }
  /**
   * Not confirmed within the tracking window, but it may still go through: the user checks
   * again later, or speeds it up or cancels it in their wallet. `signatures` while a Safe
   * transaction still needs its owners' signatures.
   */
  | { phase: "stalled"; step?: TxStep; signatures?: { have: number; need: number } };

export interface TxFlow {
  state: TxFlowPhase;
  /** Sends `calls`, or waits again on the transaction already pending for this action. */
  send: (calls: TxCall[]) => Promise<void>;
  /** True while a transaction sent for this action has no known outcome yet. */
  hasPending: boolean;
  /** Stops tracking the pending transaction, so the action can be sent again. */
  forget: () => void;
  reset: () => void;
}

/**
 * Shown when a stalled transaction's saved record is gone: settled meanwhile, or past
 * `PENDING_TX_MAX_AGE_MS`. The flow never sends the action again on its own from there.
 */
export const NO_LONGER_TRACKED =
  "This transaction is no longer tracked: it was settled, or it is more than 48 hours old. Close this and check the swap's status.";

/** How long one check waits before reporting the transaction as stalled. */
export const TRACKING_WINDOW_MS = 3 * 60 * 1000;

/** A wallet request about to go out from another account than the one it was prepared for. */
export class WrongAccountError extends Error {
  constructor(expected: Address) {
    super(
      `This was prepared for ${formatAddress(expected)}. Switch your wallet back to that account to continue.`
    );
    this.name = "WrongAccountError";
  }
}

/** Throws unless the wallet is connected to `expected`: checked right before each request. */
export function assertSigner(connected: Address | undefined, expected: Address): void {
  if (!connected || connected.toLowerCase() !== expected.toLowerCase()) {
    throw new WrongAccountError(expected);
  }
}

class WrongNetworkError extends Error {}

/** Check the connected wallet's chain, which can differ from Wagmi's configured chain. */
export function assertPolygonSigner(
  wallet: { address: Address | undefined; chainId: number | undefined },
  expected: Address
): void {
  assertSigner(wallet.address, expected);
  if (wallet.chainId !== polygon.id) throw new WrongNetworkError();
}

export function toFailurePhase(
  err: unknown,
  rejectedMessage: string
): Extract<TxFlowPhase, { phase: "rejected" | "error" | "wrongNetwork" }> {
  if (
    err instanceof WrongNetworkError ||
    (err instanceof BaseError && err.walk((cause) => cause instanceof ChainMismatchError))
  ) {
    return { phase: "wrongNetwork" };
  }
  if (isUserRejection(err)) return { phase: "rejected", message: rejectedMessage };
  return {
    phase: "error",
    message: (err as { message?: string } | null)?.message ?? "Unknown error",
  };
}

export type TxOutcome =
  | { kind: "mined"; receipt: TransactionReceipt }
  /** The wallet mined another transaction in its place: the call never ran. */
  | { kind: "replaced" }
  /** Not mined within the timeout and may still mine. `nonce` once the node has seen it. */
  | { kind: "pending"; nonce?: number }
  /** Gone from the node and its nonce used by another transaction: it can never mine. */
  | { kind: "dropped" };

type TxClient = Pick<
  PublicClient,
  "waitForTransactionReceipt" | "getTransaction" | "getTransactionCount"
>;

/**
 * Waits for a sent transaction and tells whether its call ran, may still run, or never will.
 * A transaction is only reported dropped when that is certain: the node doesn't know it and the
 * sender's nonce has moved past it. Without its nonce (never seen) it stays pending.
 */
export async function waitForTransaction(
  client: TxClient,
  sent: { hash: Hash; from: Address; nonce?: number },
  timeout: number
): Promise<TxOutcome> {
  let replacedBy: ReplacementReason | undefined;
  try {
    const receipt = await client.waitForTransactionReceipt({
      hash: sent.hash,
      timeout,
      onReplaced: ({ reason }) => {
        replacedBy = reason;
      },
    });
    // A speed-up ("repriced") runs the same call; a cancel or any other call in its place doesn't.
    if (replacedBy && replacedBy !== "repriced") return { kind: "replaced" };
    return { kind: "mined", receipt };
  } catch (e) {
    if (!(e instanceof WaitForTransactionReceiptTimeoutError)) throw e;
  }
  // null: the node doesn't know it. undefined: the lookup itself failed, which says nothing.
  const seen = await client.getTransaction({ hash: sent.hash }).then(
    (tx) => tx.nonce,
    (err: unknown) => (err instanceof TransactionNotFoundError ? null : undefined)
  );
  if (typeof seen === "number") return { kind: "pending", nonce: seen };
  if (seen === null && sent.nonce !== undefined) {
    const next = await client
      .getTransactionCount({ address: sent.from, blockTag: "latest" })
      .catch(() => undefined);
    if (next !== undefined && next > sent.nonce) return { kind: "dropped" };
  }
  return { kind: "pending", nonce: sent.nonce };
}
