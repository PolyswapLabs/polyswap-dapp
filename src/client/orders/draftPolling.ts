import type { PublicPolyswapOrder } from "@/backend/interfaces/PolyswapOrder";
import { FRESH_DRAFT_MS } from "@/shared/orders/drafts";

export const DRAFT_POLL_MS = 4_000;
/** An older draft waits on Safe co-signers or a stuck transaction: check it now and then. */
export const STALLED_DRAFT_POLL_MS = 60_000;
export const LIVE_ORDER_POLL_MS = 30_000;

/**
 * Refetch interval for the orders query. A draft turns live a few seconds after its
 * transaction, so poll quickly while one is fresh, then slowly until it goes live or the
 * listener sweeps it (after `DRAFT_MAX_AGE_MS`). Live swaps refresh to detect their trigger and fill.
 */
export function ordersRefetchInterval(
  orders: Pick<PublicPolyswapOrder, "status" | "created_at">[] | undefined,
  now = Date.now()
): number | false {
  const drafts = orders?.filter((o) => o.status === "draft") ?? [];
  const hasLive = orders?.some((o) => o.status === "live");
  if (drafts.length === 0) return hasLive ? LIVE_ORDER_POLL_MS : false;
  const fresh = drafts.some((o) => now - new Date(o.created_at).getTime() < FRESH_DRAFT_MS);
  return fresh ? DRAFT_POLL_MS : hasLive ? LIVE_ORDER_POLL_MS : STALLED_DRAFT_POLL_MS;
}
