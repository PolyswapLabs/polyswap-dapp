import assert from "node:assert/strict";
import { test } from "node:test";
import {
  toMarketViewModel,
  toPricedMarket,
  tokenPriceRequests,
} from "@/hooks/markets/marketMapper";

const unclassifiedRow = {
  id: "1",
  slug: "test",
  event_slug: "event",
  question: "Test?",
  description: null,
  category: "Crypto",
  tags: [],
  outcomes: ["Yes", "No"],
  volume: 100,
  liquidity: 10,
  end_date: null,
  clob_token_ids: ["11", "12"],
  protocol_version: null,
  position_ids: [],
  condition_id: null,
  active: false,
  neg_risk: false,
};

test("unclassified cached markets still display using their cached CLOB IDs", () => {
  assert.deepEqual(tokenPriceRequests([unclassifiedRow]), [
    { token_id: "11", side: "BUY" },
    { token_id: "11", side: "SELL" },
    { token_id: "12", side: "BUY" },
    { token_id: "12", side: "SELL" },
  ]);
  const view = toMarketViewModel(
    toPricedMarket(unclassifiedRow, { "11": { BUY: "0.4", SELL: "0.6" } })
  );
  assert.equal(view?.question, "Test?");
  assert.equal(view?.yesTokenId, "11");
  assert.equal(view?.noTokenId, "12");
  assert.equal(view?.yesProbability, 0.5);
});

test("unclassified markets with unusable cached IDs display without prices", () => {
  const row = { ...unclassifiedRow, clob_token_ids: ["11"] };
  assert.deepEqual(tokenPriceRequests([row]), []);
  const view = toMarketViewModel(toPricedMarket(row, {}));
  assert.equal(view?.question, "Test?");
  assert.equal(view?.yesTokenId, null);
});

test("classified markets keep version-selected IDs and unknown versions still throw", () => {
  const v2 = {
    ...unclassifiedRow,
    protocol_version: "v2" as const,
    position_ids: ["21", "22"],
  };
  assert.equal(toMarketViewModel(toPricedMarket(v2, {}))?.yesTokenId, "21");
  assert.throws(() =>
    tokenPriceRequests([{ ...unclassifiedRow, protocol_version: "v3" as never }])
  );
});

test("Yes and No pick their token by label, whatever the outcome order", () => {
  const row = { ...unclassifiedRow, outcomes: ["No", "Yes"] };
  const prices = { "11": { BUY: "0.2", SELL: "0.4" }, "12": { BUY: "0.7", SELL: "0.9" } };
  const view = toMarketViewModel(toPricedMarket(row, prices));
  assert.equal(view?.yesTokenId, "12");
  assert.equal(view?.noTokenId, "11");
  assert.equal(view?.yesProbability, 0.8);
  assert.equal(view?.yesBestAsk, 0.9);
  assert.equal(view?.noBestAsk, 0.4);
});

test("two outcomes not labelled Yes/No read the first outcome as YES", () => {
  const row = { ...unclassifiedRow, outcomes: ["Up", "Down"] };
  const view = toMarketViewModel(toPricedMarket(row, {}));
  assert.equal(view?.yesTokenId, "11");
  assert.equal(view?.noTokenId, "12");
});

test("only two-outcome markets are priced", () => {
  for (const outcomes of [["Yes"], ["A", "B", "C"], []]) {
    assert.equal(toPricedMarket({ ...unclassifiedRow, outcomes }, {}), null);
  }
  assert.equal(toMarketViewModel(null), null);
});

test("markets outside the known categories have no view model", () => {
  const row = { ...unclassifiedRow, category: "Knitting" };
  assert.equal(toMarketViewModel(toPricedMarket(row, {})), null);
});
