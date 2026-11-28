import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, erc20Abi, parseAbi, type Address, type Hex } from "viem";
import {
  COMPOSABLE_COW_POLLER,
  COW_SHED_FACTORY,
  composableCowPollerAbi,
  cowShedAbi,
  cowShedAddress,
  encodeRegisterFromShed,
  hasFundingShortfall,
  orderDigestFromUid,
  pollFundsHook,
  pollerScheduleId,
  shedCall,
  shedRemoveOrderCalls,
  shedTransaction,
} from "../../src/shared/cowShed";
import { COMPOSABLE_COW } from "../../src/shared/contracts";

const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const HANDLER: Address = "0x2222222222222222222222222222222222222222";
const OWNER: Address = "0x3333333333333333333333333333333333333333";
const SALT: Hex = `0x${"44".repeat(32)}`;

// Expected values read from COWShedFactory.proxyOf on Polygon (factory 0x221c…FB4CA).
for (const [account, shed] of [
  ["0x000000000000000000000000000000000000dEaD", "0xf31D290F1Fa0EE5f5539Ce4601686240cC842183"],
  [ACCOUNT, "0x49c42Cd9f2D5C46844D499aB8eccAaa594312A0a"],
] as const) {
  test(`the shed address of ${account} matches COWShedFactory.proxyOf`, () => {
    assert.equal(cowShedAddress(account), shed);
  });
}

test("the schedule id matches ComposableCowPoller.scheduleId (vector shared with PolyswapCowShed.t.sol)", () => {
  assert.equal(
    pollerScheduleId({ funder: ACCOUNT, handler: HANDLER, owner: OWNER, salt: SALT }),
    "0x719f245426fdedc5147639c5656c03495e74ad3a23c5259396e667ba90b7ab4b"
  );
});

test("a shed that doesn't exist yet is deployed through the factory", () => {
  const calls = [shedCall(OWNER, "0x1234")];
  const tx = shedTransaction(ACCOUNT, false, calls);
  assert.equal(tx.to, COW_SHED_FACTORY);
  assert.equal(tx.data.slice(0, 10), "0x4937b62b"); // executeOwnHooks((address,uint256,bytes,bool,bool)[])
  assert.deepEqual(decodeFunctionData({ abi: cowShedAbi, data: tx.data }).args, [calls]);
});

test("a deployed shed is called directly", () => {
  const tx = shedTransaction(ACCOUNT, true, [shedCall(OWNER, "0x1234")]);
  assert.equal(tx.to, cowShedAddress(ACCOUNT));
  assert.equal(tx.data.slice(0, 10), "0xc764c615"); // trustedExecuteHooks((address,uint256,bytes,bool,bool)[])
});

test("a shed sub-call can never fail silently", () => {
  assert.deepEqual(shedCall(OWNER, "0x1234"), {
    target: OWNER,
    value: 0n,
    callData: "0x1234",
    allowFailure: false,
    isDelegateCall: false,
  });
});

test("a fresh funding schedule is registered at auth epoch 0", () => {
  const data = encodeRegisterFromShed({
    handler: HANDLER,
    funder: ACCOUNT,
    owner: OWNER,
    salt: SALT,
    staticInput: "0xdeadbeef",
  });
  assert.equal(data.slice(0, 10), "0x81b1b677");
  const { functionName, args } = decodeFunctionData({ abi: composableCowPollerAbi, data });
  assert.equal(functionName, "registerFromShed");
  assert.deepEqual(args, [
    {
      handler: HANDLER,
      authEpoch: 0n,
      funder: ACCOUNT,
      owner: OWNER,
      salt: SALT,
      staticInput: "0xdeadbeef",
    },
  ]);
});

test("the pollFunds pre-hook targets the poller with CoW Swap's gas budget", () => {
  const id = pollerScheduleId({ funder: ACCOUNT, handler: HANDLER, owner: OWNER, salt: SALT });
  const hook = pollFundsHook(id);
  assert.equal(hook.target, COMPOSABLE_COW_POLLER);
  assert.equal(hook.gasLimit, "350000");
  assert.equal(hook.callData.slice(0, 10), "0xf8374030");
  assert.deepEqual(decodeFunctionData({ abi: composableCowPollerAbi, data: hook.callData }).args, [
    id,
  ]);
});

const ORDER_HASH: Hex = `0x${"ab".repeat(32)}`;
const TOKEN: Address = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
const removeAbi = parseAbi(["function remove(bytes32 singleOrderHash)"]);

test("a shed removal without pulled funds only removes the order", () => {
  for (const refund of [undefined, { token: TOKEN, to: ACCOUNT, amount: 0n }]) {
    const [remove, ...rest] = shedRemoveOrderCalls(ORDER_HASH, refund);
    assert.equal(rest.length, 0);
    assert.equal(remove?.target, COMPOSABLE_COW);
    assert.deepEqual(decodeFunctionData({ abi: removeAbi, data: remove?.callData ?? "0x" }).args, [
      ORDER_HASH,
    ]);
  }
});

test("a shed removal returns pulled funds to the account in the same batch", () => {
  const [, transfer, ...rest] = shedRemoveOrderCalls(ORDER_HASH, {
    token: TOKEN,
    to: ACCOUNT,
    amount: 5n,
  });
  assert.equal(rest.length, 0);
  assert.equal(transfer?.target, TOKEN);
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: transfer?.callData ?? "0x" }), {
    functionName: "transfer",
    args: [ACCOUNT, 5n],
  });
});

test("the order digest is the first 32 bytes of a CoW order UID", () => {
  const digest = `0x${"12".repeat(32)}`;
  assert.equal(orderDigestFromUid(`${digest}${"34".repeat(20)}${"56".repeat(4)}`), digest);
});

test("a funding shortfall needs an unfunded order and too little balance or allowance", () => {
  assert.equal(hasFundingShortfall([false, 10n, 10n], 10n), false);
  assert.equal(hasFundingShortfall([false, 9n, 100n], 10n), true);
  assert.equal(hasFundingShortfall([false, 100n, 9n], 10n), true);
  assert.equal(hasFundingShortfall([true, 0n, 0n], 10n), false);
});
