import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarketRow } from "@/backend/interfaces/Market";
import { enrichRecommendation } from "@/backend/services/marketRecommendationScoring";

const source = { outcomes: '["No","Yes"]', clobTokenIds: '["11","12"]', positionIds: ["21", "22"] };

test("recommendations accept V2 position IDs, preserve outcome order and reject protocol changes", () => {
  const now = Date.now();
  const candidate: MarketRow = {
    id: "1",
    slug: "test",
    event_slug: "event",
    question: "Test?",
    description: null,
    category: "Crypto",
    tags: [],
    outcomes: ["No", "Yes"],
    volume: 100000,
    liquidity: 20000,
    end_date: new Date(now + 30 * 86400000),
    clob_token_ids: ["11", "12"],
    protocol_version: "v2",
    position_ids: ["21", "22"],
    condition_id: "condition",
    active: true,
    neg_risk: false,
  };
  const gamma = {
    ...source,
    id: "1",
    version: "v2",
    active: true,
    closed: false,
    acceptingOrders: true,
    outcomePrices: '["0.4","0.6"]',
    volume24hrClob: 5000,
    liquidityClob: 20000,
    spread: 0.01,
  };
  const result = enrichRecommendation(candidate, gamma, now);
  assert.equal(result.market?.yesTokenId, "22");
  assert.equal(result.market?.noTokenId, "21");
  assert.equal(
    enrichRecommendation(candidate, { ...gamma, version: "v1" }, now).rejection,
    "protocol_mismatch"
  );
});
