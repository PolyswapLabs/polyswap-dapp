import type { PublicPolyswapOrder } from "@/backend/interfaces/PolyswapOrder";
import { FRESH_DRAFT_MS } from "@/shared/orders/drafts";

export const DRAFT_POLL_MS = 4_000;
/** An older draft waits on Safe co-signers or a stuck transaction: check it now and then. */
export const STALLED_DRAFT_POLL_MS = 60_000;

/**
 * Refetch interval for the orders query. A draft turns live a few seconds after its
 * transaction, so poll quickly while one is fresh, then slowly until it goes live or the
 * listener sweeps it (after `DRAFT_MAX_AGE_MS`), so the polling always stops.
 */
export function ordersRefetchInterval(
  orders: Pick<PublicPolyswapOrder, "status" | "created_at">[] | undefined,
  now = Date.now()
): number | false {
  const drafts = orders?.filter((o) => o.status === "draft") ?? [];
  if (drafts.length === 0) return false;
  const fresh = drafts.some((o) => now - new Date(o.created_at).getTime() < FRESH_DRAFT_MS);
  return fresh ? DRAFT_POLL_MS : STALLED_DRAFT_POLL_MS;
}
