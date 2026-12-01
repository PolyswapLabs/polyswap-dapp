import assert from "node:assert/strict";
import { test } from "node:test";
import { getTradingAssetIds } from "@/shared/polymarket/protocol";

const source = { outcomes: '["No","Yes"]', clobTokenIds: '["11","12"]', positionIds: ["21", "22"] };

test("version selects IDs even when both arrays exist; invalid identifiers fail closed", () => {
  assert.deepEqual(getTradingAssetIds({ ...source, protocolVersion: "v1" }), ["11", "12"]);
  assert.deepEqual(getTradingAssetIds({ ...source, protocolVersion: "v2" }), ["21", "22"]);
  for (const protocolVersion of [null, undefined, "v3"]) {
    assert.throws(() => getTradingAssetIds({ ...source, protocolVersion }));
  }
  for (const ids of [
    ["1", "1"],
    ["1"],
    ["1", "0xabc"],
    ["1", "0"],
    ["1", (1n << 256n).toString()],
  ]) {
    assert.throws(() => getTradingAssetIds({ ...source, protocolVersion: "v2", positionIds: ids }));
  }
});
