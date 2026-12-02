import assert from "node:assert/strict";
import { test } from "node:test";
import type { Hash } from "viem";
import {
  callsStatusToSafeTxStatus,
  multisigTxToSafeTxStatus,
  outcomeAtUsedNonce,
  statusForHash,
  toFailurePhase,
} from "@/hooks/safe/safeTxState";

const HASH = `0x${"a".repeat(64)}` as Hash;
const receipts = [{ transactionHash: HASH }];

test("wallet rejections are told apart from failures", () => {
  const rejected = { phase: "rejected", message: "You rejected the request in Safe" };
  assert.deepEqual(toFailurePhase({ code: 4001, message: "no" }), rejected);
  assert.deepEqual(toFailurePhase({ code: "ACTION_REJECTED" }), rejected);
  assert.deepEqual(toFailurePhase(new Error("boom")), { phase: "error", message: "boom" });
  assert.deepEqual(toFailurePhase({}), { phase: "error", message: "Unknown error" });
});

test("a pending batch awaits execution", () => {
  assert.deepEqual(callsStatusToSafeTxStatus({ status: "pending" }), {
    kind: "awaitingExecution",
  });
});

test("a successful batch needs a receipt before it counts as executed", () => {
  assert.deepEqual(callsStatusToSafeTxStatus({ status: "success", receipts }), {
    kind: "executed",
    onChainHash: HASH,
  });
  assert.equal(callsStatusToSafeTxStatus({ status: "success", receipts: [] }), null);
});

test("a failed batch with a receipt reverted onchain", () => {
  assert.deepEqual(callsStatusToSafeTxStatus({ status: "failure", statusCode: 500, receipts }), {
    kind: "reverted",
    onChainHash: HASH,
  });
});

function errorMessage(statusCode?: number): string | undefined {
  const status = callsStatusToSafeTxStatus({ status: "failure", statusCode });
  return status?.kind === "error" ? status.error.message : undefined;
}

test("a failed batch without a receipt is an error naming its cause", () => {
  assert.equal(errorMessage(400), "The wallet cancelled the request.");
  assert.equal(errorMessage(600), "Transaction failed (status 600).");
  assert.equal(errorMessage(), "Transaction failed (status unknown).");
});

test("an unknown batch status reports nothing", () => {
  assert.equal(callsStatusToSafeTxStatus({ status: undefined }), null);
});

const multisigTx = {
  isExecuted: false,
  isSuccessful: null,
  transactionHash: null,
  confirmations: [],
  confirmationsRequired: 2,
};

test("an unexecuted multisig tx reports its signature progress", () => {
  const confirmation = {} as never;
  assert.deepEqual(multisigTxToSafeTxStatus({ ...multisigTx, confirmations: [confirmation] }), {
    kind: "awaitingSignatures",
    have: 1,
    need: 2,
  });
  assert.deepEqual(
    multisigTxToSafeTxStatus({ ...multisigTx, confirmations: [confirmation, confirmation] }),
    { kind: "awaitingExecution" }
  );
});

test("an executed multisig tx reports its outcome once it is indexed", () => {
  const executed = { ...multisigTx, isExecuted: true, transactionHash: HASH };
  assert.deepEqual(multisigTxToSafeTxStatus({ ...executed, isSuccessful: true }), {
    kind: "executed",
    onChainHash: HASH,
  });
  assert.deepEqual(multisigTxToSafeTxStatus({ ...executed, isSuccessful: false }), {
    kind: "reverted",
    onChainHash: HASH,
  });
  assert.equal(multisigTxToSafeTxStatus(executed), null);
});

const proposal = {
  to: "0x1111111111111111111111111111111111111111",
  value: "0",
  data: "0xabcdef",
  operation: 0,
} as const;
const executedAt = (overrides: object = {}) => ({
  ...proposal,
  isExecuted: true,
  isSuccessful: true,
  transactionHash: HASH,
  confirmations: [],
  confirmationsRequired: 1,
  ...overrides,
});

test("a proposal rebuilt under another hash and executed at its nonce ran", () => {
  // Safe-via-WC can rebuild the SafeTx: same calls, different hash and case.
  const rebuilt = executedAt({
    to: proposal.to.toUpperCase().replace("0X", "0x"),
    data: "0xABCDEF",
  });
  assert.deepEqual(outcomeAtUsedNonce(proposal, rebuilt), { kind: "executed", onChainHash: HASH });
  assert.deepEqual(outcomeAtUsedNonce(proposal, executedAt({ isSuccessful: false })), {
    kind: "reverted",
    onChainHash: HASH,
  });
});

test("a different transaction executed at the proposal's nonce means it never ran", () => {
  // A Safe{Wallet} rejection is an empty call to the Safe itself.
  const rejection = executedAt({ to: "0x2222222222222222222222222222222222222222", data: null });
  assert.deepEqual(outcomeAtUsedNonce(proposal, rejection), { kind: "replaced" });
  assert.deepEqual(outcomeAtUsedNonce(proposal, executedAt({ value: "1" })), { kind: "replaced" });
  assert.deepEqual(outcomeAtUsedNonce(proposal, executedAt({ operation: 1 })), {
    kind: "replaced",
  });
});

test("nothing is concluded while the service hasn't indexed the executed transaction", () => {
  assert.equal(outcomeAtUsedNonce(proposal, null), null);
});

const HASH_A = `0x${"aa".repeat(32)}` as const;
const HASH_B = `0x${"bb".repeat(32)}` as const;
const executed = { kind: "executed", onChainHash: HASH_A } as const;

test("a transaction's status is reported for its own hash", () => {
  assert.deepEqual(statusForHash({ hash: HASH_A, status: executed }, HASH_A), executed);
});

test("a new transaction does not inherit the previous one's terminal status", () => {
  assert.deepEqual(statusForHash({ hash: HASH_A, status: executed }, HASH_B), { kind: "idle" });
});
