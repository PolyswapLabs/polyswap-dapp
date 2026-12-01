import assert from "node:assert/strict";
import { test } from "node:test";
import { marketQueryOptions } from "@/hooks/markets/useMarkets";

test("no market is requested for an order without a market id", () => {
  assert.equal(marketQueryOptions("").enabled, false);
});

test("a market is requested when there is an identifier", () => {
  assert.equal(marketQueryOptions("abc").enabled, true);
});
