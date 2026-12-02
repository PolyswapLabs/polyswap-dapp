import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Address, Hash } from "viem";
import {
  PENDING_TX_MAX_AGE_MS,
  clearCreationSigning,
  clearPendingTx,
  confirmCreationSigning,
  isActionSettledByOrder,
  pendingTxTargetFromKey,
  pendingTxTargetKey,
  parsePendingTx,
  parseCreationSigning,
  readCreationSigningSnapshot,
  readPendingTx,
  serializePendingTx,
  subscribePendingTxs,
  writeCreationSigning,
  writePendingTx,
  type PendingTx,
} from "@/client/pendingTx";

const ACCOUNT: Address = "0xAbCdEf0000000000000000000000000000000001";
const HASH: Hash = `0x${"ab".repeat(32)}`;

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
  configurable: true,
});
Object.defineProperty(globalThis, "window", {
  value: { addEventListener: () => undefined, removeEventListener: () => undefined },
  configurable: true,
});

beforeEach(() => store.clear());

const record = (overrides: Record<string, unknown> = {}): PendingTx =>
  ({
    orderId: 42,
    action: "cancel",
    account: ACCOUNT,
    ref: { kind: "tx", hash: HASH, nonce: 3 },
    step: 0,
    calls: [
      { to: "0x1111111111111111111111111111111111111111", data: "0x12", value: 10n ** 30n },
      { to: "0x2222222222222222222222222222222222222222", label: "Create" },
    ],
    ts: Date.now(),
    ...overrides,
  }) as PendingTx;

test("a record round-trips through storage, bigint call values included", () => {
  const tx = record();
  assert.deepEqual(parsePendingTx(serializePendingTx(tx)), tx);
});

test("a written record is read back for its account and order action only", () => {
  writePendingTx(record());
  // Addresses are case-insensitive.
  const lower = ACCOUNT.toLowerCase() as Address;
  assert.equal(readPendingTx(lower, { orderId: 42, action: "cancel" })?.ref.kind, "tx");
  assert.equal(readPendingTx(ACCOUNT, { orderId: 42, action: "create" }), null);
  assert.equal(readPendingTx(ACCOUNT, { orderId: 43, action: "cancel" }), null);
  const other: Address = "0x9999999999999999999999999999999999999999";
  assert.equal(readPendingTx(other, { orderId: 42, action: "cancel" }), null);
});

test("each ref kind is accepted", () => {
  for (const ref of [
    { kind: "tx", hash: HASH },
    { kind: "batch", id: "0xbatch" },
    { kind: "safe", safeTxHash: HASH, via: "5792" },
  ] as const) {
    assert.deepEqual(parsePendingTx(serializePendingTx(record({ ref })))?.ref, ref);
  }
});

for (const [name, raw] of [
  ["malformed JSON", "{"],
  ["a JSON null", "null"],
  ["an invalid hash", serializePendingTx(record({ ref: { kind: "tx", hash: "0x12" as Hash } }))],
  ["an unknown action", serializePendingTx(record({ action: "other" as never }))],
  ["a step past the calls", serializePendingTx(record({ step: 2 }))],
  [
    "an unknown Safe path",
    JSON.stringify({ ...record(), calls: [], ref: { kind: "safe", safeTxHash: HASH, via: "x" } }),
  ],
] as const) {
  test(`${name} is not a record`, () => {
    assert.equal(parsePendingTx(raw), null);
  });
}

test("an invalid or expired record is removed when read", () => {
  writePendingTx(record({ ts: Date.now() - PENDING_TX_MAX_AGE_MS - 1000 }));
  assert.equal(readPendingTx(ACCOUNT, { orderId: 42, action: "cancel" }), null);
  assert.equal(store.size, 0);
});

test("writes and clears notify subscribers; clearing nothing doesn't", () => {
  let calls = 0;
  const unsubscribe = subscribePendingTxs(() => calls++);
  writePendingTx(record());
  clearPendingTx(ACCOUNT, { orderId: 42, action: "cancel" });
  clearPendingTx(ACCOUNT, { orderId: 42, action: "cancel" });
  unsubscribe();
  writePendingTx(record());
  assert.equal(calls, 2);
  assert.equal(store.size, 1);
});

test("the server's order phase settles a pending creation or cancellation", () => {
  assert.equal(isActionSettledByOrder("create", "draft"), false);
  assert.equal(isActionSettledByOrder("create", "live"), true);
  assert.equal(isActionSettledByOrder("cancel", "live"), false);
  assert.equal(isActionSettledByOrder("cancel", "canceled"), true);
  // Filled before the removal mined: there is nothing left to cancel.
  assert.equal(isActionSettledByOrder("cancel", "filled"), true);
});

test("a record is tracked for 48 hours, like the draft it was sent for", () => {
  const hour = 60 * 60 * 1000;
  writePendingTx(record({ ts: Date.now() - 47 * hour }));
  assert.notEqual(readPendingTx(ACCOUNT, { orderId: 42, action: "cancel" }), null);
  writePendingTx(record({ ts: Date.now() - 49 * hour }));
  assert.equal(readPendingTx(ACCOUNT, { orderId: 42, action: "cancel" }), null);
});

const TOKEN: Address = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";

test("a shed withdrawal is tracked per token, apart from any order action", () => {
  const withdraw = { action: "withdraw" as const, token: TOKEN };
  writePendingTx(record({ action: "withdraw", token: TOKEN, orderId: undefined }));
  assert.equal(readPendingTx(ACCOUNT, withdraw)?.action, "withdraw");
  // Case-insensitive token, and no clash with an order's records.
  assert.notEqual(
    readPendingTx(ACCOUNT, { action: "withdraw", token: TOKEN.toLowerCase() as Address }),
    null
  );
  assert.equal(readPendingTx(ACCOUNT, { orderId: 42, action: "cancel" }), null);
});

test("target keys round-trip and keep the format order records were saved in", () => {
  assert.equal(pendingTxTargetKey({ action: "cancel", orderId: 42 }), "42.cancel");
  for (const target of [
    { action: "create" as const, orderId: 7 },
    { action: "withdraw" as const, token: TOKEN.toLowerCase() as Address },
  ]) {
    assert.deepEqual(pendingTxTargetFromKey(pendingTxTargetKey(target)), target);
  }
});

test("a creation can retain its original calls before submission and after the pending record clears", () => {
  const target = { action: "create", orderId: 42 } as const;
  const tx = record(target);
  const signing = { orderHash: HASH, calls: tx.calls, ts: tx.ts };
  writeCreationSigning(ACCOUNT, target.orderId, signing);

  assert.equal(readPendingTx(ACCOUNT, target), null);
  assert.deepEqual(parseCreationSigning(readCreationSigningSnapshot(ACCOUNT, 42)), signing);
  assert.equal(readCreationSigningSnapshot(ACCOUNT, 43), null);

  writePendingTx(tx);
  clearPendingTx(ACCOUNT, target);
  assert.deepEqual(parseCreationSigning(readCreationSigningSnapshot(ACCOUNT, 42)), signing);

  confirmCreationSigning(ACCOUNT, target);
  assert.deepEqual(parseCreationSigning(readCreationSigningSnapshot(ACCOUNT, 42)), {
    ...signing,
    confirmed: true,
  });
  clearCreationSigning(ACCOUNT, 42);
  assert.equal(readCreationSigningSnapshot(ACCOUNT, 42), null);
});

test("expired or invalid creation details cannot be recovered for signing", () => {
  writeCreationSigning(ACCOUNT, 42, {
    orderHash: HASH,
    calls: record().calls,
    ts: Date.now() - PENDING_TX_MAX_AGE_MS - 1,
  });
  assert.equal(parseCreationSigning(readCreationSigningSnapshot(ACCOUNT, 42)), null);
  assert.equal(parseCreationSigning('{"calls":[]}'), null);
});

test("a withdrawal record without a valid token is not a record", () => {
  assert.equal(
    parsePendingTx(serializePendingTx(record({ action: "withdraw", token: "0x12" }))),
    null
  );
});
