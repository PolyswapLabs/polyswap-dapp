import type { Address, Hash, Hex } from "viem";
import type { TxCall } from "@/client/tx";
import { DRAFT_MAX_AGE_MS } from "@/shared/orders/drafts";

/**
 * Transactions sent for an order whose outcome isn't known yet, saved in localStorage so a
 * reload, a closed modal or another visit resumes tracking them instead of sending the same
 * action twice. A record is removed only once its outcome is certain.
 */

export type PendingTxAction = "create" | "cancel" | "withdraw";

/** The order action a signing flow sends: at most one transaction is pending for it. */
export interface PendingTxTarget {
  orderId: number;
  action: PendingTxAction;
}

export type PendingTxRef =
  /** One EOA transaction. `nonce` is filled in once the node has seen it. */
  | { kind: "tx"; hash: Hash; nonce?: number }
  /** An EIP-5792 batch sent from an EOA. */
  | { kind: "batch"; id: string }
  /** A Safe transaction, proposed through `eth_sendTransaction` or `wallet_sendCalls`. */
  | { kind: "safe"; safeTxHash: Hash; via: "safetx" | "5792" };

export interface PendingTx extends PendingTxTarget {
  account: Address;
  ref: PendingTxRef;
  /** Index in `calls` of the call `ref` sent; the calls after it are still to be sent. */
  step: number;
  calls: TxCall[];
  /** When the record was written (ms). */
  ts: number;
}

/**
 * A record this old is dropped without an outcome and the frontend stops tracking it: the same
 * limit after which the listener deletes a draft that never confirmed.
 */
export const PENDING_TX_MAX_AGE_MS = DRAFT_MAX_AGE_MS;

const KEY_PREFIX = "polyswap.pendingTx";
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ACTIONS: readonly PendingTxAction[] = ["create", "cancel", "withdraw"];

function storageKey(account: Address, { orderId, action }: PendingTxTarget): string {
  return `${KEY_PREFIX}.${account.toLowerCase()}.${orderId}.${action}`;
}

type StoredCall = { to: Address; data?: Hex; value?: string; label?: string };
type StoredPendingTx = Omit<PendingTx, "calls"> & { calls: StoredCall[] };

/** Call values are bigints, which JSON can't hold: they're stored as decimal strings. */
export function serializePendingTx(tx: PendingTx): string {
  const stored: StoredPendingTx = {
    ...tx,
    calls: tx.calls.map(({ value, ...call }) =>
      value === undefined ? call : { ...call, value: value.toString() }
    ),
  };
  return JSON.stringify(stored);
}

function isRef(ref: unknown): ref is PendingTxRef {
  if (!ref || typeof ref !== "object") return false;
  const r = ref as Record<string, unknown>;
  switch (r.kind) {
    case "tx":
      return (
        typeof r.hash === "string" &&
        HASH.test(r.hash) &&
        (r.nonce === undefined || Number.isInteger(r.nonce))
      );
    case "batch":
      return typeof r.id === "string" && r.id.length > 0;
    case "safe":
      return (
        typeof r.safeTxHash === "string" &&
        HASH.test(r.safeTxHash) &&
        (r.via === "safetx" || r.via === "5792")
      );
    default:
      return false;
  }
}

function isStoredCall(call: unknown): call is StoredCall {
  if (!call || typeof call !== "object") return false;
  const c = call as Record<string, unknown>;
  return (
    typeof c.to === "string" &&
    (c.data === undefined || typeof c.data === "string") &&
    (c.value === undefined || (typeof c.value === "string" && /^\d+$/.test(c.value)))
  );
}

/** Null for anything that isn't a well-formed record. */
export function parsePendingTx(raw: string): PendingTx | null {
  let parsed: StoredPendingTx;
  try {
    parsed = JSON.parse(raw) as StoredPendingTx;
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.account !== "string" ||
    !Number.isInteger(parsed.orderId) ||
    !ACTIONS.includes(parsed.action) ||
    !isRef(parsed.ref) ||
    !Number.isInteger(parsed.step) ||
    !Array.isArray(parsed.calls) ||
    !parsed.calls.every(isStoredCall) ||
    parsed.step < 0 ||
    parsed.step >= parsed.calls.length ||
    typeof parsed.ts !== "number"
  ) {
    return null;
  }
  return {
    ...parsed,
    calls: parsed.calls.map(({ value, ...call }) =>
      value === undefined ? call : { ...call, value: BigInt(value) }
    ),
  };
}

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Calls `listener` whenever a record changes, in this tab or another one. */
export function subscribePendingTxs(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(KEY_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The stored record if it is well-formed, for this target and not expired. Pure. */
export function validPendingTx(raw: string | null, target: PendingTxTarget): PendingTx | null {
  if (raw === null) return null;
  const tx = parsePendingTx(raw);
  const valid =
    tx &&
    tx.orderId === target.orderId &&
    tx.action === target.action &&
    Date.now() - tx.ts <= PENDING_TX_MAX_AGE_MS;
  return valid ? tx : null;
}

/** The record for this account's order action; a malformed or expired one is removed. */
export function readPendingTx(account: Address, target: PendingTxTarget): PendingTx | null {
  const key = storageKey(account, target);
  const raw = localStorage.getItem(key);
  const tx = validPendingTx(raw, target);
  if (raw !== null && !tx) localStorage.removeItem(key);
  return tx;
}

/** The raw stored string, stable between writes: a snapshot for `useSyncExternalStore`. */
export function readPendingTxSnapshot(account: Address, target: PendingTxTarget): string | null {
  return localStorage.getItem(storageKey(account, target));
}

export function writePendingTx(tx: PendingTx): void {
  localStorage.setItem(storageKey(tx.account, tx), serializePendingTx(tx));
  notify();
}

export function clearPendingTx(account: Address, target: PendingTxTarget): void {
  const key = storageKey(account, target);
  if (localStorage.getItem(key) === null) return;
  localStorage.removeItem(key);
  notify();
}

/**
 * True once the server shows the action's result, which settles a record even when the user
 * never comes back to check it: the listener turns a created draft live and records removals.
 */
export function isActionSettledByOrder(action: PendingTxAction, phase: string): boolean {
  switch (action) {
    case "create":
      return phase !== "draft";
    case "cancel":
      return phase !== "draft" && phase !== "live";
    case "withdraw":
      // The withdrawal removes an order that is already final: its phase doesn't change.
      return false;
  }
}
