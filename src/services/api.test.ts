import { afterEach, describe, expect, it, vi } from "vitest";
import { apiService } from "./api";

const tx = { to: "0x1111111111111111111111111111111111111111", data: "0x12", value: "0" };
const base = {
  orderId: 1,
  polymarketOrderHash: `0x${"aa".repeat(32)}`,
  orderHash: `0x${"bb".repeat(32)}`,
  sellToken: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
  sellAmount: "1000000",
};
const cowshed = {
  ...base,
  kind: "cowshed",
  shed: "0x49c42Cd9f2D5C46844D499aB8eccAaa594312A0a",
  shedDeployed: false,
  poller: "0xd8088f0d57dB91AC6404FB3a9723A890100a6bB3",
  approvalTx: tx,
  setupTx: tx,
};
const safe = {
  ...base,
  kind: "safe",
  tx,
  batchTx: [tx, tx],
  fallbackSetupTx: null,
  vaultRelayer: "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110",
};

function respond(data: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status: 200 }))
  );
  return apiService.createPolyswapOrder({} as never);
}

afterEach(() => vi.unstubAllGlobals());

describe("createPolyswapOrder response validation", () => {
  it.each([
    ["safe", safe],
    ["cowshed", cowshed],
    ["cowshed without approval", { ...cowshed, approvalTx: null }],
  ])("accepts a %s order", async (_name, data) => {
    await expect(respond(data)).resolves.toEqual(data);
  });

  it.each([
    ["cowshed without setupTx", { ...cowshed, setupTx: undefined }],
    ["cowshed without shed", { ...cowshed, shed: undefined }],
    ["order without kind", { ...safe, kind: undefined }],
    ["safe without tx", { ...safe, tx: undefined }],
  ])("rejects a %s", async (_name, data) => {
    await expect(respond(data)).rejects.toThrow();
  });
});
