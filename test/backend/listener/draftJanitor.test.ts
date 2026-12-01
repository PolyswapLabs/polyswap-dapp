import assert from "node:assert/strict";
import { test } from "node:test";
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";

process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/polyswap_migration_test";
process.env.ENVIRONMENT = "local";
process.env.RPC_URL = "http://127.0.0.1:1";

const { orderRepository } = await import("@/backend/db/orderRepository");
const { sweepStaleDrafts } = await import("@/backend/listener/cron/draftJanitor");
const { DRAFT_MAX_AGE_MS } = await import("@/shared/orders/drafts");

test("drafts are swept only once they are 48 hours old without an on-chain order", async (t) => {
  let cutoff: Date | undefined;
  const deleted: number[] = [];
  const draft = { id: 9, owner: "0x1111111111111111111111111111111111111111", order_hash: null };
  t.mock.method(orderRepository, "findDraftsOlderThan", async (c: Date) => {
    cutoff = c;
    return [draft as unknown as PolyswapOrderRow];
  });
  t.mock.method(orderRepository, "deletePolyswapOrderById", async (id: number) => {
    deleted.push(id);
  });

  const before = Date.now();
  await sweepStaleDrafts();
  assert.equal(DRAFT_MAX_AGE_MS, 48 * 60 * 60 * 1000);
  // A draft waiting 47h (Safe co-signers, a stuck transaction) is left alone.
  assert.ok(cutoff && Math.abs(cutoff.getTime() - (before - DRAFT_MAX_AGE_MS)) < 1000);
  assert.deepEqual(deleted, [9]);
});
