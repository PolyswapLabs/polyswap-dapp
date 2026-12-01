import type { Address, Hash } from "viem";
import type { SafeMultisigTxResponse } from "@/client/safe/types";

/**
 * Safe migrated from `safe-transaction-{chain}.safe.global` to a
 * chain-agnostic gateway. The old hostname 308-redirects.
 * Polygon shortname = "pol".
 */
const TX_SVC_BASE = "https://api.safe.global/tx-service/pol/api/v1";

export type FetchResult =
  | { kind: "ok"; tx: SafeMultisigTxResponse }
  | { kind: "notFound" } // safeTxHash not yet indexed by Safe — keep retrying
  | { kind: "error"; error: Error };

export async function fetchMultisigTransaction(
  safeTxHash: Hash,
  signal?: AbortSignal
): Promise<FetchResult> {
  const url = `${TX_SVC_BASE}/multisig-transactions/${safeTxHash}/`;
  try {
    const res = await fetch(url, { signal, headers: { accept: "application/json" } });
    if (res.status === 404) return { kind: "notFound" };
    if (!res.ok) {
      return { kind: "error", error: new Error(`Safe API ${res.status}`) };
    }
    const tx = (await res.json()) as SafeMultisigTxResponse;
    return { kind: "ok", tx };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      // Caller-driven cancellation — rethrow so React effects can clean up cleanly.
      throw e;
    }
    const error = e instanceof Error ? e : new Error(String(e));
    return { kind: "error", error };
  }
}

export type ExecutedAtNonceResult =
  | { kind: "ok"; tx: SafeMultisigTxResponse | null }
  | { kind: "error"; error: Error };

/** The transaction the Safe executed at `nonce`; null while the service hasn't indexed one. */
export async function fetchExecutedAtNonce(
  safe: Address,
  nonce: number,
  signal?: AbortSignal
): Promise<ExecutedAtNonceResult> {
  const url = `${TX_SVC_BASE}/safes/${safe}/multisig-transactions/?nonce=${nonce}&executed=true`;
  try {
    const res = await fetch(url, { signal, headers: { accept: "application/json" } });
    if (!res.ok) return { kind: "error", error: new Error(`Safe API ${res.status}`) };
    const body = (await res.json()) as { results?: SafeMultisigTxResponse[] };
    return { kind: "ok", tx: body.results?.find((tx) => tx.isExecuted) ?? null };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { kind: "error", error: e instanceof Error ? e : new Error(String(e)) };
  }
}
