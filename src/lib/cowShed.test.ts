import { decodeFunctionData, erc20Abi, parseAbi, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
  COMPOSABLE_COW_POLLER,
  COW_SHED_FACTORY,
  composableCowPollerAbi,
  cowShedAbi,
  cowShedAddress,
  encodeRegisterFromShed,
  orderDigestFromUid,
  pollFundsHook,
  pollerScheduleId,
  shedCall,
  shedRemoveOrderCalls,
  shedTransaction,
} from "./cowShed";

const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const HANDLER: Address = "0x2222222222222222222222222222222222222222";
const OWNER: Address = "0x3333333333333333333333333333333333333333";
const SALT: Hex = `0x${"44".repeat(32)}`;
const COMPOSABLE_COW: Address = "0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74";

describe("cowShedAddress", () => {
  // Expected values read from COWShedFactory.proxyOf on Polygon (factory 0x221c…FB4CA).
  it.each([
    ["0x000000000000000000000000000000000000dEaD", "0xf31D290F1Fa0EE5f5539Ce4601686240cC842183"],
    [ACCOUNT, "0x49c42Cd9f2D5C46844D499aB8eccAaa594312A0a"],
  ] as const)("derives the on-chain proxyOf(%s)", (account, shed) => {
    expect(cowShedAddress(account)).toBe(shed);
  });
});

describe("pollerScheduleId", () => {
  it("matches ComposableCowPoller.scheduleId (vector shared with PolyswapCowShed.t.sol)", () => {
    expect(pollerScheduleId({ funder: ACCOUNT, handler: HANDLER, owner: OWNER, salt: SALT })).toBe(
      "0x719f245426fdedc5147639c5656c03495e74ad3a23c5259396e667ba90b7ab4b"
    );
  });
});

describe("shedTransaction", () => {
  const calls = [shedCall(OWNER, "0x1234")];

  it("deploys the shed through the factory on first use", () => {
    const tx = shedTransaction(ACCOUNT, false, calls);
    expect(tx.to).toBe(COW_SHED_FACTORY);
    expect(tx.data.slice(0, 10)).toBe("0x4937b62b"); // executeOwnHooks((address,uint256,bytes,bool,bool)[])
    const { args } = decodeFunctionData({ abi: cowShedAbi, data: tx.data });
    expect(args).toEqual([calls]);
  });

  it("calls the deployed shed directly afterwards", () => {
    const tx = shedTransaction(ACCOUNT, true, calls);
    expect(tx.to).toBe(cowShedAddress(ACCOUNT));
    expect(tx.data.slice(0, 10)).toBe("0xc764c615"); // trustedExecuteHooks((address,uint256,bytes,bool,bool)[])
  });

  it("never lets a sub-call fail silently", () => {
    expect(calls[0]).toEqual({
      target: OWNER,
      value: 0n,
      callData: "0x1234",
      allowFailure: false,
      isDelegateCall: false,
    });
  });
});

describe("poller encoding", () => {
  it("registers a fresh schedule at auth epoch 0", () => {
    const data = encodeRegisterFromShed({
      handler: HANDLER,
      funder: ACCOUNT,
      owner: OWNER,
      salt: SALT,
      staticInput: "0xdeadbeef",
    });
    expect(data.slice(0, 10)).toBe("0x81b1b677");
    const { functionName, args } = decodeFunctionData({ abi: composableCowPollerAbi, data });
    expect(functionName).toBe("registerFromShed");
    expect(args).toEqual([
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

  it("builds the pollFunds pre-hook", () => {
    const id = pollerScheduleId({ funder: ACCOUNT, handler: HANDLER, owner: OWNER, salt: SALT });
    const hook = pollFundsHook(id);
    expect(hook.target).toBe(COMPOSABLE_COW_POLLER);
    expect(hook.gasLimit).toBe("350000");
    expect(hook.callData.slice(0, 10)).toBe("0xf8374030");
    expect(decodeFunctionData({ abi: composableCowPollerAbi, data: hook.callData }).args).toEqual([
      id,
    ]);
  });
});

describe("shedRemoveOrderCalls", () => {
  const orderHash: Hex = `0x${"ab".repeat(32)}`;
  const token: Address = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
  const removeAbi = parseAbi(["function remove(bytes32 singleOrderHash)"]);

  it("only removes the order when nothing was pulled into the shed", () => {
    for (const refund of [undefined, { token, to: ACCOUNT, amount: 0n }]) {
      const [remove, ...rest] = shedRemoveOrderCalls(COMPOSABLE_COW, orderHash, refund);
      expect(rest).toHaveLength(0);
      expect(remove?.target).toBe(COMPOSABLE_COW);
      expect(decodeFunctionData({ abi: removeAbi, data: remove?.callData ?? "0x" }).args).toEqual([
        orderHash,
      ]);
    }
  });

  it("returns pulled funds to the account in the same batch", () => {
    const calls = shedRemoveOrderCalls(COMPOSABLE_COW, orderHash, {
      token,
      to: ACCOUNT,
      amount: 5n,
    });
    const [, transfer, ...rest] = calls;
    expect(rest).toHaveLength(0);
    expect(transfer?.target).toBe(token);
    expect(decodeFunctionData({ abi: erc20Abi, data: transfer?.callData ?? "0x" })).toEqual({
      functionName: "transfer",
      args: [ACCOUNT, 5n],
    });
  });
});

it("orderDigestFromUid keeps the 32-byte digest of a CoW order UID", () => {
  const digest = `0x${"12".repeat(32)}`;
  expect(orderDigestFromUid(`${digest}${"34".repeat(20)}${"56".repeat(4)}`)).toBe(digest);
});
