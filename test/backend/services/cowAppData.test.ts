import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { keccak256, toBytes, type Hex } from "viem";
import {
  createCowAppData,
  createCowAppDataHashOrDefault,
  registerCowAppData,
} from "@/backend/services/cowAppDataService";
import { pollFundsHook } from "@/shared/cowShed";

const NONCE = `0x${"11".repeat(32)}` as Hex;
const OTHER_HASH = `0x${"22".repeat(32)}`;
const appData = createCowAppData({ nonce: NONCE, environment: "test" });
const options = { apiBase: "https://cow.test/polygon/" };
const registered = () => Response.json(appData.appDataHash, { status: 201 });

function stubFetch(t: TestContext, respond: (request: number) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const mocked = t.mock.method(globalThis, "fetch", (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return respond(calls.length);
  }) as typeof fetch);
  return { calls, restore: () => mocked.mock.restore() };
}

test("AppData is registered with one PUT and the returned hash is verified", async (t) => {
  const { calls } = stubFetch(t, registered);

  await registerCowAppData(appData, options);

  const url = `https://cow.test/polygon/api/v1/app_data/${appData.appDataHash}`;
  assert.deepEqual(
    calls.map((call) => [call.url, call.init?.method ?? "GET"]),
    [[url, "PUT"]]
  );
  assert.equal(calls[0]?.init?.body, JSON.stringify({ fullAppData: appData.fullAppData }));
  assert.ok(calls.every((call) => call.init?.signal instanceof AbortSignal));
});

test("a failed registration or invalid hash is rejected without another request", async (t) => {
  for (const [respond, message] of [
    [() => new Response("unavailable", { status: 503 }), /registration failed \(503\)/],
    [() => new Response(OTHER_HASH), /different AppData hash/],
    [() => new Response(""), /invalid AppData hash/],
  ] as const) {
    const { calls, restore } = stubFetch(t, respond);
    await assert.rejects(registerCowAppData(appData, options), message);
    assert.equal(calls.length, 1);
    restore();
  }
});

test("a 429 retries the same PUT after Retry-After with a fresh timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls } = stubFetch(t, (request) =>
    request === 1
      ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } })
      : registered()
  );

  const registration = registerCowAppData(appData, { ...options, timeoutMs: 5_000 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1_999);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await registration;

  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.url, calls[0]?.url);
  assert.equal(calls[1]?.init?.method, "PUT");
  assert.equal(calls[1]?.init?.body, calls[0]?.init?.body);
  assert.notEqual(calls[1]?.init?.signal, calls[0]?.init?.signal);
});

test("a second 429 ends the retry after the default delay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls } = stubFetch(t, () => new Response("slow down", { status: 429 }));

  const rejection = assert.rejects(
    registerCowAppData(appData, { ...options, timeoutMs: 5_000 }),
    /registration failed \(429\): slow down/
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(999);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await rejection;
  assert.equal(calls.length, 2);
});

test("a Retry-After date beyond the retry wait budget returns the 429", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  const { calls } = stubFetch(
    t,
    () =>
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": new Date(Date.now() + 6_000).toUTCString() },
      })
  );

  await assert.rejects(
    registerCowAppData(appData, { ...options, timeoutMs: 5_000 }),
    /registration failed \(429\): slow down/
  );
  assert.equal(calls.length, 1);
});

test("AppData whose content does not match its hash is rejected before registration", async (t) => {
  const forged = { ...appData, appDataHash: keccak256(toBytes("something else")) };
  const { calls } = stubFetch(t, registered);
  await assert.rejects(registerCowAppData(forged, options), /hashes to/);
  assert.equal(calls.length, 0);
});

test("an out-of-range timeout is refused before any request", async (t) => {
  const { calls } = stubFetch(t, registered);
  for (const timeoutMs of [249, 30_001, 1000.5]) {
    await assert.rejects(
      registerCowAppData(appData, { ...options, timeoutMs }),
      /timeout must be between/
    );
  }
  assert.equal(calls.length, 0);
});

test("a failed registration falls back to the default AppData", async (t) => {
  stubFetch(t, () => new Response("no", { status: 500 }));
  const previous = process.env.APP_DATA;
  delete process.env.APP_DATA;
  t.after(() => {
    if (previous !== undefined) process.env.APP_DATA = previous;
  });
  assert.equal(await createCowAppDataHashOrDefault(options), `0x${"00".repeat(32)}`);
});

test("pre-hooks are embedded in the CoW metadata.hooks schema", () => {
  const hook = pollFundsHook(`0x${"ab".repeat(32)}`);
  const hooked = createCowAppData({ nonce: NONCE, environment: "test", preHooks: [hook] });

  assert.deepEqual(hooked.document.metadata, { hooks: { pre: [hook] } });
  assert.deepEqual(JSON.parse(hooked.fullAppData).metadata.hooks.pre[0], {
    target: hook.target,
    callData: hook.callData,
    gasLimit: "350000",
  });
  assert.equal(hooked.appDataHash, keccak256(toBytes(hooked.fullAppData)));
});

test("AppData without hooks keeps empty metadata", () => {
  assert.deepEqual(createCowAppData({ nonce: NONCE }).document.metadata, {});
  assert.deepEqual(createCowAppData({ nonce: NONCE, preHooks: [] }).document.metadata, {});
});
