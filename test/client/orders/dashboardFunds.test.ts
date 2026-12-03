import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  erc20Abi,
  parseAbi,
  toHex,
  type Hex,
} from "viem";
import { polygon } from "viem/chains";
import { readDashboardFunds } from "@/client/orders/dashboardFunds";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { COMPOSABLE_COW, GPV2_SETTLEMENT, VAULT_RELAYER } from "@/shared/contracts";
import { COMPOSABLE_COW_POLLER, composableCowPollerAbi, cowShedAddress } from "@/shared/cowShed";

const ACCOUNT = "0x1111111111111111111111111111111111111111";
const SHED = cowShedAddress(ACCOUNT);
const TOKEN = "0x2222222222222222222222222222222222222222";
const HASH: Hex = `0x${"33".repeat(32)}`;
const UID = `0x${"ab".repeat(56)}`;
const BLOCK_NUMBER = 98_365_000n;
const settlementAbi = parseAbi(["function filledAmount(bytes uid) view returns (uint256)"]);

const order = (overrides: Partial<OrderViewModel> = {}) =>
  ({
    id: "41",
    ownerType: "safe",
    owner: ACCOUNT,
    sellToken: TOKEN,
    sellSymbol: "USDC",
    sellAmountWei: 100_000n,
    endTime: new Date("2027-01-01T05:00:00Z"),
    orderUid: UID,
    orderHash: HASH,
    pollerScheduleId: null,
    ...overrides,
  }) as OrderViewModel;

const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value]);
const bool = (value: boolean) => encodeAbiParameters([{ type: "bool" }], [value]);
type Response = Hex | undefined;

function stubRpc(t: TestContext, respond: (target: string, data: Hex) => Response) {
  const batches: { count: number; block: string }[] = [];
  const client = createPublicClient({
    chain: polygon,
    transport: custom({
      async request({ method, params }) {
        assert.equal(method, "eth_call");
        const [{ data }, block] = params as [{ data: Hex }, string];
        const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data });
        if (functionName !== "aggregate3") throw new Error("Expected an aggregate3 call");
        const [calls] = args;
        batches.push({ count: calls.length, block });
        return encodeFunctionResult({
          abi: multicall3Abi,
          functionName: "aggregate3",
          result: calls.map(({ target, callData }) => {
            const response = respond(target, callData);
            return { success: response !== undefined, returnData: response ?? "0x" };
          }),
        });
      },
    }),
  });
  const block = t.mock.method(
    client,
    "getBlock",
    async () =>
      ({ number: BLOCK_NUMBER, timestamp: 1000n }) as Awaited<ReturnType<typeof client.getBlock>>
  );
  return { client, block, batches };
}

test("Safe checks share ERC-20 reads and only report issues for swaps still awaiting settlement", async (t) => {
  const first = order();
  const second = order({ id: "42", orderUid: `0x${"cd".repeat(56)}` });
  let recordedFill = 0n;
  let balance = 0n;
  let approval = first.sellAmountWei;
  const { client, block, batches } = stubRpc(t, (target, data) => {
    if (target === GPV2_SETTLEMENT) {
      const { args } = decodeFunctionData({ abi: settlementAbi, data });
      return uint(args[0] === UID ? recordedFill : 0n);
    }
    assert.equal(target, TOKEN);
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName === "balanceOf") {
      assert.deepEqual(args, [ACCOUNT]);
      return uint(balance);
    }
    assert.equal(functionName, "allowance");
    assert.deepEqual(args, [ACCOUNT, VAULT_RELAYER]);
    return uint(approval);
  });
  const snapshot = () => readDashboardFunds(client, ACCOUNT, SHED, [first, second], []);
  const initial = await snapshot();
  assert.match(initial.fundingIssues.get(first.id) ?? "", /USDC balance in your Safe/);
  assert.match(initial.fundingIssues.get(second.id) ?? "", /USDC balance in your Safe/);
  assert.equal(block.mock.callCount(), 0);
  assert.deepEqual(batches, [{ count: 4, block: "latest" }]);

  recordedFill = first.sellAmountWei;
  balance = second.sellAmountWei;
  approval = 0n;
  const toppedUp = await snapshot();
  assert.equal(toppedUp.fundingIssues.get(first.id), null);
  assert.match(
    toppedUp.fundingIssues.get(second.id) ?? "",
    /approval to spend USDC from your Safe/
  );

  approval = second.sellAmountWei;
  assert.equal((await snapshot()).fundingIssues.get(second.id), null);
});

test("EOA funding and withdrawal reservations share a pinned batch and respect already-pulled funds", async (t) => {
  const eoa = order({ ownerType: "cowshed", owner: SHED, pollerScheduleId: HASH });
  let alreadyFunded = false;
  let walletBalance: bigint | undefined = 0n;
  let pollerApproval = 0n;
  const { client, block, batches } = stubRpc(t, (target, data) => {
    if (target === GPV2_SETTLEMENT) return uint(0n);
    if (target === COMPOSABLE_COW) return bool(true);
    if (target === COMPOSABLE_COW_POLLER) {
      const { args } = decodeFunctionData({ abi: composableCowPollerAbi, data });
      assert.deepEqual(args, [HASH, UID.slice(0, 66)]);
      return bool(alreadyFunded);
    }
    assert.equal(target, TOKEN);
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName === "balanceOf") {
      if (args[0] === SHED) return uint(eoa.sellAmountWei);
      assert.equal(args[0], ACCOUNT);
      return walletBalance === undefined ? undefined : uint(walletBalance);
    }
    assert.equal(functionName, "allowance");
    return uint(args[1] === VAULT_RELAYER ? eoa.sellAmountWei : pollerApproval);
  });
  const snapshot = () => readDashboardFunds(client, ACCOUNT, SHED, [eoa], [eoa]);

  const initial = await snapshot();
  assert.match(initial.fundingIssues.get(eoa.id) ?? "", /USDC balance in your wallet/);
  assert.equal(initial.shedSnapshot?.orders.get(eoa.id)?.funded, false);
  assert.equal(initial.shedSnapshot?.balances.get(TOKEN), eoa.sellAmountWei);
  assert.equal(block.mock.callCount(), 1);
  assert.deepEqual(batches, [{ count: 7, block: toHex(BLOCK_NUMBER) }]);

  walletBalance = eoa.sellAmountWei;
  assert.match((await snapshot()).fundingIssues.get(eoa.id) ?? "", /approval for the CoW Poller/);

  walletBalance = undefined;
  pollerApproval = eoa.sellAmountWei;
  const inconclusive = await snapshot();
  assert.equal(inconclusive.fundingIssues.has(eoa.id), false);
  assert.ok(inconclusive.shedSnapshot);

  alreadyFunded = true;
  const moved = await snapshot();
  assert.equal(moved.fundingIssues.get(eoa.id), null);
  assert.equal(moved.shedSnapshot?.orders.get(eoa.id)?.funded, true);
});
