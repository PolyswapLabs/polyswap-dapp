import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  createPolyswapOrder,
  getOrderById,
  getOrdersByAccount,
  readApiResponse,
} from "@/client/api/polyswapApi";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const hasSuccess = (value: unknown): value is { success: true } =>
  (value as { success?: unknown }).success === true;

test("a successful response returns the parsed body", async () => {
  assert.deepEqual(await readApiResponse(json({ success: true }), hasSuccess), { success: true });
});

test("a failed response surfaces the API error and its id", async () => {
  await assert.rejects(
    readApiResponse(json({ message: "Nope", errorId: "abc" }, 400), hasSuccess),
    /Nope Error ID: abc/
  );
});

test("a failed response without details reports the status", async () => {
  await assert.rejects(readApiResponse(json({}, 503), hasSuccess), /HTTP 503/);
});

test("a success status with an unexpected body is rejected", async () => {
  await assert.rejects(
    readApiResponse(json({ success: false }), hasSuccess),
    /Invalid API response/
  );
});

test("a 200 response reporting failure is not treated as an empty order list", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    json({ success: false, message: "Lookup failed" })
  );
  await assert.rejects(getOrdersByAccount("0xabc"), /Lookup failed/);
});

test("the owner's orders are returned", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ success: true, data: [{ id: 1 }] }));
  assert.deepEqual(await getOrdersByAccount("0xabc"), [{ id: 1 }]);
});

const apiTx = { to: "0x1111111111111111111111111111111111111111", data: "0x12", value: "0" };
const orderBase = {
  orderId: 1,
  polymarketOrderHash: `0x${"aa".repeat(32)}`,
  orderHash: `0x${"bb".repeat(32)}`,
  sellToken: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
  sellAmount: "1000000",
};
const cowShedOrder = {
  ...orderBase,
  kind: "cowshed",
  shed: "0x49c42Cd9f2D5C46844D499aB8eccAaa594312A0a",
  shedDeployed: false,
  poller: "0xd8088f0d57dB91AC6404FB3a9723A890100a6bB3",
  approvalTx: apiTx,
  setupTx: apiTx,
};
const safeOrder = {
  ...orderBase,
  kind: "safe",
  tx: apiTx,
  batchTx: [apiTx, apiTx],
  fallbackSetupTx: null,
  vaultRelayer: "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110",
};

function createOrderReturning(t: TestContext, data: unknown) {
  t.mock.method(globalThis, "fetch", async () => json({ success: true, data }));
  return createPolyswapOrder({} as never);
}

for (const [name, data] of [
  ["a Safe order", safeOrder],
  ["a Safe order with domain verifier setup", { ...safeOrder, domainVerifierSetupTx: apiTx }],
  ["a CoW Shed order", cowShedOrder],
  ["a CoW Shed order without approval", { ...cowShedOrder, approvalTx: null }],
] as const) {
  test(`the create-order response accepts ${name}`, async (t) => {
    assert.deepEqual(await createOrderReturning(t, data), data);
  });
}

for (const [name, data] of [
  ["a CoW Shed order without setupTx", { ...cowShedOrder, setupTx: undefined }],
  ["a CoW Shed order without shed", { ...cowShedOrder, shed: undefined }],
  ["an order without kind", { ...safeOrder, kind: undefined }],
  ["a Safe order without tx", { ...safeOrder, tx: undefined }],
  ["a malformed Safe domain verifier call", { ...safeOrder, domainVerifierSetupTx: {} }],
] as const) {
  test(`the create-order response rejects ${name}`, async (t) => {
    await assert.rejects(createOrderReturning(t, data), /Invalid API response/);
  });
}

const HASH = "0xabc0000000000000000000000000000000000000000000000000000000000001";

test("an order is read fresh from the server by id", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: true, data: { id: 7, status: "live", order_hash: HASH } })
  );

  const order = await getOrderById(7);

  const [url, init] = fetchMock.mock.calls[0]?.arguments ?? [];
  assert.equal(url, "/api/polyswap/orders/id/7");
  assert.equal((init as RequestInit).cache, "no-store");
  assert.equal(order?.status, "live");
});

test("an order the server cannot find reads as null", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: false, error: "Order not found" }, { status: 404 })
  );

  assert.equal(await getOrderById(7), null);
});
