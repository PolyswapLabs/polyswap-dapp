import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DRAFT_POLL_MS,
  LIVE_ORDER_POLL_MS,
  STALLED_DRAFT_POLL_MS,
  ordersRefetchInterval,
} from "@/client/orders/draftPolling";

test("orders are polled quickly while a draft is fresh, slowly while one is stalled", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const live = { status: "live" as const, created_at: at(600) };
  const draft = (minutesAgo: number) => ({ status: "draft" as const, created_at: at(minutesAgo) });
  assert.equal(ordersRefetchInterval([live, draft(2)], now), DRAFT_POLL_MS);
  // Waiting on Safe co-signers or a stuck transaction: checked now and then until swept.
  assert.equal(ordersRefetchInterval([draft(30)], now), STALLED_DRAFT_POLL_MS);
  assert.equal(ordersRefetchInterval([live, draft(30)], now), LIVE_ORDER_POLL_MS);
  assert.equal(ordersRefetchInterval([draft(30), draft(1)], now), DRAFT_POLL_MS);
  assert.equal(ordersRefetchInterval([live], now), LIVE_ORDER_POLL_MS);
  assert.equal(ordersRefetchInterval([{ status: "filled", created_at: at(5) }], now), false);
  assert.equal(ordersRefetchInterval(undefined, now), false);
});
