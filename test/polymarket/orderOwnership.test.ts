import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import type { PolyswapOrderRow } from "../../src/backend/interfaces/PolyswapOrder";
import { reconstructStaticInput } from "../../src/backend/listener/cron/orderHealthCheck";
import {
  cowShedOwnership,
  ownershipOfOnChainOrder,
  safeOwnership,
} from "../../src/backend/orders/orderOwnership";
import { detectAccountKind, isEoaCode } from "../../src/backend/rpc/accountKind";
import { decodeStaticInput } from "../../src/backend/utils/conditionalOrderCodec";
import { cowShedAddress, pollerScheduleId } from "../../src/shared/cowShed";

const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const SAFE: Address = "0x5555555555555555555555555555555555555555";
const ORDER = {
  handler: "0x2222222222222222222222222222222222222222" as Address,
  salt: `0x${"44".repeat(32)}` as Hex,
};
const DELEGATED: Hex = `0xef0100${"ab".repeat(20)}`;

for (const [code, expected] of [
  [undefined, true],
  ["0x", true],
  [DELEGATED, true],
  [`0xef0100${"ab".repeat(21)}`, false],
  ["0x6080604052", false],
] as const) {
  test(`code ${code} ${expected ? "is" : "is not"} an EOA`, () => {
    assert.equal(isEoaCode(code), expected);
  });
}

const client = (code: Hex | undefined, isSafe: boolean) => ({
  getCode: async () => code,
  readContract: (async () => {
    if (!isSafe) throw new Error("execution reverted");
    return 1n;
  }) as never,
});

test("plain and EIP-7702 delegated EOAs are EOAs", async () => {
  assert.equal(await detectAccountKind(client(undefined, false), ACCOUNT), "eoa");
  assert.equal(await detectAccountKind(client(DELEGATED, false), ACCOUNT), "eoa");
});

test("Safes are recognised and other smart accounts are rejected", async () => {
  assert.equal(await detectAccountKind(client("0x6080", true), ACCOUNT), "safe");
  assert.equal(await detectAccountKind(client("0x6080", false), ACCOUNT), "unsupported");
});

test("an EOA order is owned by its shed, settles to the EOA and names its poller schedule", () => {
  const shed = cowShedAddress(ACCOUNT);
  assert.deepEqual(cowShedOwnership(ACCOUNT, ORDER), {
    owner: shed,
    ownerType: "cowshed",
    account: ACCOUNT,
    receiver: ACCOUNT,
    pollerScheduleId: pollerScheduleId({ funder: ACCOUNT, owner: shed, ...ORDER }),
  });
});

test("an on-chain order owned by its receiver's shed is classified as an EOA order", () => {
  assert.deepEqual(
    ownershipOfOnChainOrder(cowShedAddress(ACCOUNT), ACCOUNT, ORDER),
    cowShedOwnership(ACCOUNT, ORDER)
  );
});

test("any other on-chain owner is its own account and keeps the committed receiver", () => {
  assert.deepEqual(ownershipOfOnChainOrder(SAFE, SAFE, ORDER), safeOwnership(SAFE));
  assert.equal(ownershipOfOnChainOrder(SAFE, ACCOUNT, ORDER).receiver, ACCOUNT);
});

test("staticInput is rebuilt with the stored receiver, not the on-chain owner", () => {
  const order = {
    owner: cowShedAddress(ACCOUNT).toLowerCase(),
    receiver: ACCOUNT,
    sell_token: "0x2791bca1f2de4661ed88a30c99a7a9449aa84174",
    buy_token: "0x7ceb23fd6bc0add59e62ac25578270cff1b9f619",
    sell_amount: "1000000",
    min_buy_amount: "1",
    start_time: new Date("2026-10-17T00:00:00Z"),
    end_time: new Date("2026-11-17T00:00:00Z"),
    polymarket_order_hash: `0x${"aa".repeat(32)}`,
    app_data: `0x${"bb".repeat(32)}`,
    polymarket_maker_amount: "5000000",
  } as PolyswapOrderRow;

  assert.equal(decodeStaticInput(reconstructStaticInput(order)).receiver, ACCOUNT);
});
