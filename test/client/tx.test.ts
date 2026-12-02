import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BaseError,
  ChainMismatchError,
  TransactionNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Hash,
  type ReplacementReason,
  type TransactionReceipt,
} from "viem";
import { polygon, sepolia } from "viem/chains";
import {
  WrongAccountError,
  assertPolygonSigner,
  assertSigner,
  toFailurePhase,
  waitForTransaction,
} from "@/client/tx";

const SENT: Hash = `0x${"11".repeat(32)}`;
const MINED: Hash = `0x${"22".repeat(32)}`;
const FROM: Address = "0x3333333333333333333333333333333333333333";
const receipt = { transactionHash: MINED, status: "success" } as TransactionReceipt;

type Client = Parameters<typeof waitForTransaction>[0];

const unused = (async () => {
  throw new Error("not called");
}) as never;

function minedClient(replacedBy?: ReplacementReason): Client {
  return {
    waitForTransactionReceipt: (async ({ onReplaced }) => {
      if (replacedBy) {
        onReplaced?.({ reason: replacedBy } as Parameters<NonNullable<typeof onReplaced>>[0]);
      }
      return receipt;
    }) as Client["waitForTransactionReceipt"],
    getTransaction: unused,
    getTransactionCount: unused,
  };
}

function timedOutClient(
  lookup: () => Promise<unknown>,
  nextNonce: () => Promise<number> = unused
): Client {
  return {
    waitForTransactionReceipt: (async () => {
      throw new WaitForTransactionReceiptTimeoutError({ hash: SENT });
    }) as Client["waitForTransactionReceipt"],
    getTransaction: lookup as Client["getTransaction"],
    getTransactionCount: nextNonce as Client["getTransactionCount"],
  };
}

const notFound = async () => {
  throw new TransactionNotFoundError({ hash: SENT });
};

test("a mined transaction, or a sped-up one, reports the receipt that executed", async () => {
  const sent = { hash: SENT, from: FROM };
  assert.deepEqual(await waitForTransaction(minedClient(), sent, 1), { kind: "mined", receipt });
  assert.deepEqual(await waitForTransaction(minedClient("repriced"), sent, 1), {
    kind: "mined",
    receipt,
  });
});

test("a transaction cancelled or replaced in the wallet never ran", async () => {
  for (const reason of ["cancelled", "replaced"] as const) {
    assert.deepEqual(await waitForTransaction(minedClient(reason), { hash: SENT, from: FROM }, 1), {
      kind: "replaced",
    });
  }
});

test("a timed-out transaction the node still knows stays pending and reports its nonce", async () => {
  const known = timedOutClient(async () => ({ hash: SENT, nonce: 7 }));
  assert.deepEqual(await waitForTransaction(known, { hash: SENT, from: FROM }, 1), {
    kind: "pending",
    nonce: 7,
  });
});

test("a failed lookup says nothing about the transaction: it stays pending", async () => {
  const flaky = timedOutClient(async () => {
    throw new Error("rate limited");
  });
  assert.deepEqual(await waitForTransaction(flaky, { hash: SENT, from: FROM, nonce: 7 }, 1), {
    kind: "pending",
    nonce: 7,
  });
});

test("a vanished transaction whose nonce another one used was dropped", async () => {
  const gone = timedOutClient(notFound, async () => 8);
  assert.deepEqual(await waitForTransaction(gone, { hash: SENT, from: FROM, nonce: 7 }, 1), {
    kind: "dropped",
  });
});

test("a vanished transaction can still mine while its nonce is unused or unknown", async () => {
  // Nonce 7 not used yet: the wallet may still broadcast it.
  const unusedNonce = timedOutClient(notFound, async () => 7);
  assert.deepEqual(await waitForTransaction(unusedNonce, { hash: SENT, from: FROM, nonce: 7 }, 1), {
    kind: "pending",
    nonce: 7,
  });
  // Never seen by the node, so its nonce is unknown: nothing proves it is gone.
  const neverSeen = timedOutClient(notFound);
  assert.deepEqual(await waitForTransaction(neverSeen, { hash: SENT, from: FROM }, 1), {
    kind: "pending",
    nonce: undefined,
  });
});

test("a wallet request goes out only from the account it was prepared for", () => {
  // Addresses compare case-insensitively.
  assert.doesNotThrow(() => assertSigner(FROM.toLowerCase() as Address, FROM));
  assert.throws(
    () => assertSigner("0x4444444444444444444444444444444444444444", FROM),
    (e) => e instanceof WrongAccountError && /prepared for 0x3333…3333/.test(e.message)
  );
  assert.throws(() => assertSigner(undefined, FROM), WrongAccountError);
});

test("a Polygon wallet request is blocked on Sepolia and allowed after switching", () => {
  const wallet = { address: FROM, chainId: sepolia.id };
  assert.throws(
    () => assertPolygonSigner(wallet, FROM),
    (error) => {
      assert.deepEqual(toFailurePhase(error, "Cancelled"), { phase: "wrongNetwork" });
      return true;
    }
  );
  assert.doesNotThrow(() => assertPolygonSigner({ ...wallet, chainId: polygon.id }, FROM));
  assert.throws(
    () => assertPolygonSigner({ ...wallet, address: undefined }, FROM),
    WrongAccountError
  );
});

test("a nested Viem chain mismatch becomes a recoverable network error", () => {
  const error = new BaseError("Could not send transaction", {
    cause: new ChainMismatchError({ chain: polygon, currentChainId: sepolia.id }),
  });
  assert.deepEqual(toFailurePhase(error, "Cancelled"), { phase: "wrongNetwork" });
});
