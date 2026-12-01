import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getContractAddress,
  isAddressEqual,
  keccak256,
  pad,
  parseAbi,
  parseAbiParameters,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { COMPOSABLE_COW } from "@/shared/contracts";

/**
 * EOA orders follow CoW Swap's TWAP-for-EOA design: the order is owned by the
 * EOA's CoW Shed (a deterministic proxy whose ERC-1271 check is forwarded to
 * ComposableCoW) and funded just-in-time by the ComposableCowPoller, which pulls
 * the sell amount from the EOA in a `pollFunds` pre-hook at settlement.
 *
 * CoW Shed v2.1.0 (ComposableCoW flavour) and ComposableCowPoller v1.2.0 share
 * the same CREATE2 addresses on every chain; the poller is pinned to this factory.
 * @see https://github.com/cowdao-grants/cow-shed
 * @see https://github.com/cowprotocol/composable-cow/blob/main/src/ComposableCowPoller.sol
 */
export const COW_SHED_FACTORY: Address = "0x221c28Ec177CF7da6f837DfD0052Ba8F265Fb4CA";
export const COW_SHED_IMPLEMENTATION: Address = "0xF0D400089d5b9fACA64E3422AD6614546587cfFB";
export const COMPOSABLE_COW_POLLER: Address = "0xd8088f0d57dB91AC6404FB3a9723A890100a6bB3";

/** Gas forwarded to the `pollFunds` pre-hook (same budget as CoW Swap's EOA TWAP). */
export const POLL_FUNDS_HOOK_GAS_LIMIT = "350000";

/** `COWShedFactory.PROXY_CREATION_CODE()`, used to derive shed addresses off-chain. */
const COW_SHED_PROXY_CREATION_CODE: Hex =
  "0x60a03461009557601f61033d38819003918201601f19168301916001600160401b0383118484101761009957808492604094855283398101031261009557610052602061004b836100ad565b92016100ad565b6080527f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc5560405161027b90816100c28239608051818181608b01526101750152f35b5f80fd5b634e487b7160e01b5f52604160045260245ffd5b51906001600160a01b03821682036100955756fe60806040526004361015610018575b3661019757610197565b5f3560e01c8063025b22bc146100375763f851a4400361000e57610116565b346101125760207ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc3601126101125760043573ffffffffffffffffffffffffffffffffffffffff81169081810361011257337f000000000000000000000000000000000000000000000000000000000000000073ffffffffffffffffffffffffffffffffffffffff160361010d577f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc557fbc7cd75a20ee27fd9adebab32041f755214dbc6bffa90cc0225b39da2e5c2d3b5f80a2005b61023d565b5f80fd5b34610112575f7ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc36011261011257602061014e61016c565b73ffffffffffffffffffffffffffffffffffffffff60405191168152f35b33300361010d577f000000000000000000000000000000000000000000000000000000000000000090565b60ff7f68df44b1011761f481358c0f49a711192727fb02c377d697bcb0ea8ff8393ac0541615806101f0575b1561023d577ff92ee8a9000000000000000000000000000000000000000000000000000000005f5260045ffd5b507fc4d66de8000000000000000000000000000000000000000000000000000000007fffffffff000000000000000000000000000000000000000000000000000000005f351614156101c3565b5f807f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc54368280378136915af43d5f803e15610277573d5ff35b3d5ffd";

export const cowShedAbi = parseAbi([
  "struct Call { address target; uint256 value; bytes callData; bool allowFailure; bool isDelegateCall; }",
  "function executeOwnHooks(Call[] calls) payable returns (address proxy)",
  "function trustedExecuteHooks(Call[] calls)",
  "function proxyOf(address who) view returns (address)",
]);

export const composableCowPollerAbi = parseAbi([
  "struct Schedule { address handler; uint96 authEpoch; address funder; address owner; bytes32 salt; bytes staticInput; }",
  "function registerFromShed(Schedule schedule) returns (bytes32 id)",
  "function pollFunds(bytes32 id) returns (bool)",
  "function funded(bytes32 id, bytes32 orderDigest) view returns (bool)",
  "function COW_SHED_FACTORY() view returns (address)",
]);

const composableCowRemoveAbi = parseAbi(["function remove(bytes32 singleOrderHash)"]);

export interface ShedCall {
  target: Address;
  value: bigint;
  callData: Hex;
  allowFailure: boolean;
  isDelegateCall: boolean;
}

/** CoW appData hook (`metadata.hooks` schema v0.2.0). */
export interface CowHook {
  target: Address;
  callData: Hex;
  gasLimit: string;
}

export interface PollerSchedule {
  handler: Address;
  /** The EOA debited at settlement. */
  funder: Address;
  /** The order owner (the funder's shed), credited at settlement. */
  owner: Address;
  salt: Hex;
  staticInput: Hex;
}

/** A shed call that must succeed: any failure reverts the whole batch. */
export function shedCall(target: Address, callData: Hex): ShedCall {
  return { target, value: 0n, callData, allowFailure: false, isDelegateCall: false };
}

/** Deterministic address of `account`'s CoW Shed (mirrors `COWShedFactory.proxyOf`). */
export function cowShedAddress(account: Address): Address {
  return getContractAddress({
    opcode: "CREATE2",
    from: COW_SHED_FACTORY,
    salt: pad(account, { size: 32 }),
    bytecode: concat([
      COW_SHED_PROXY_CREATION_CODE,
      encodeAbiParameters(parseAbiParameters("address, address"), [
        COW_SHED_IMPLEMENTATION,
        account,
      ]),
    ]),
  });
}

/**
 * Fails when the deployed poller isn't pinned to this factory or the off-chain
 * shed derivation diverges from `proxyOf`: either would make every EOA order unfundable.
 */
export async function verifyCowShedDeployment(
  client: Pick<PublicClient, "readContract">
): Promise<void> {
  const [pollerFactory, sampleShed] = await Promise.all([
    client.readContract({
      address: COMPOSABLE_COW_POLLER,
      abi: composableCowPollerAbi,
      functionName: "COW_SHED_FACTORY",
    }),
    client.readContract({
      address: COW_SHED_FACTORY,
      abi: cowShedAbi,
      functionName: "proxyOf",
      args: [COMPOSABLE_COW_POLLER],
    }),
  ]);
  if (!isAddressEqual(pollerFactory, COW_SHED_FACTORY)) {
    throw new Error(
      `ComposableCowPoller is pinned to factory ${pollerFactory}, expected ${COW_SHED_FACTORY}`
    );
  }
  if (!isAddressEqual(sampleShed, cowShedAddress(COMPOSABLE_COW_POLLER))) {
    throw new Error("Off-chain CoW Shed address derivation does not match COWShedFactory.proxyOf");
  }
}

/**
 * The single transaction `account` sends to run `calls` as its shed: through the
 * factory while the shed doesn't exist (it deploys it first), then on the shed
 * itself. Both entry points only act on the caller's own shed.
 */
export function shedTransaction(
  account: Address,
  deployed: boolean,
  calls: ShedCall[]
): { to: Address; data: Hex } {
  return deployed
    ? {
        to: cowShedAddress(account),
        data: encodeFunctionData({
          abi: cowShedAbi,
          functionName: "trustedExecuteHooks",
          args: [calls],
        }),
      }
    : {
        to: COW_SHED_FACTORY,
        data: encodeFunctionData({
          abi: cowShedAbi,
          functionName: "executeOwnHooks",
          args: [calls],
        }),
      };
}

/** Mirrors `ComposableCowPoller.scheduleId`: independent of staticInput, so appData can embed it. */
export function pollerScheduleId({
  funder,
  handler,
  owner,
  salt,
}: Omit<PollerSchedule, "staticInput">): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("address, address, address, bytes32"), [
      funder,
      handler,
      owner,
      salt,
    ])
  );
}

/** Registers the funding schedule from the funder's shed. Fresh schedules start at auth epoch 0. */
export function encodeRegisterFromShed(schedule: PollerSchedule): Hex {
  return encodeFunctionData({
    abi: composableCowPollerAbi,
    functionName: "registerFromShed",
    args: [{ ...schedule, authEpoch: 0n }],
  });
}

/** GPv2 order digest: the first 32 bytes of a CoW order UID (digest ‖ owner ‖ validTo). */
export function orderDigestFromUid(orderUid: string): Hex {
  return orderUid.slice(0, 66) as Hex;
}

/** Pre-hook pulling the order's sell amount from the funder into the shed at settlement. */
export function pollFundsHook(scheduleId: Hex): CowHook {
  return {
    target: COMPOSABLE_COW_POLLER,
    callData: encodeFunctionData({
      abi: composableCowPollerAbi,
      functionName: "pollFunds",
      args: [scheduleId],
    }),
    gasLimit: POLL_FUNDS_HOOK_GAS_LIMIT,
  };
}

/**
 * Shed calls removing a conditional order and, when the poller already pulled its
 * sell amount into the shed, returning those funds to the account.
 */
export function shedRemoveOrderCalls(
  orderHash: Hex,
  refund?: { token: Address; to: Address; amount: bigint }
): ShedCall[] {
  const calls = [
    shedCall(
      COMPOSABLE_COW,
      encodeFunctionData({ abi: composableCowRemoveAbi, functionName: "remove", args: [orderHash] })
    ),
  ];
  if (refund && refund.amount > 0n) calls.push(shedTransferCall(refund));
  return calls;
}

/** A shed call sending `amount` of `token` out of the shed to `to`. */
export function shedTransferCall({
  token,
  to,
  amount,
}: {
  token: Address;
  to: Address;
  amount: bigint;
}): ShedCall {
  return shedCall(
    token,
    encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] })
  );
}

/** What the shed's balance owes to one of its orders, from on-chain reads. */
export interface ShedOrderFunding {
  sellToken: Address;
  sellAmount: bigint;
  /** Still in ComposableCoW.singleOrders: not removed. */
  authorised: boolean;
  /** The poller already pulled the sell amount into the shed. Null when it can't be read yet. */
  funded: boolean | null;
  /** GPv2Settlement.filledAmount. Null when the order UID isn't known yet. */
  filled: bigint | null;
  /** The order's last valid second (its validTo). */
  validTo: number;
}

/**
 * Sell tokens in the shed an order can still spend at settlement: it is authorised, unexpired,
 * and funded but unfilled. An order whose funding can't be read yet is counted too, so a
 * withdrawal never takes what a live order may need.
 */
export function reservedInShed(
  orders: readonly ShedOrderFunding[],
  token: Address,
  nowSeconds: number
): bigint {
  let reserved = 0n;
  for (const order of orders) {
    if (order.sellToken.toLowerCase() !== token.toLowerCase()) continue;
    if (!order.authorised || order.validTo <= nowSeconds) continue;
    const fundsInShed = order.funded === null || (order.funded && order.filled === 0n);
    if (fundsInShed) reserved += order.sellAmount;
  }
  return reserved;
}

/**
 * Sell tokens the account can take back from its shed: everything the shed holds of `token`
 * beyond what its live orders still need. Covers funds pulled for orders that were removed,
 * expired or never settled, whenever they arrived.
 */
export function withdrawableFromShed(balance: bigint, reserved: bigint): bigint {
  return balance > reserved ? balance - reserved : 0n;
}

/** What the poller still needs before a CoW Shed order can settle. */
export interface CowShedFundingSource {
  pollerScheduleId: Hex;
  orderUid: string;
  sellToken: Address;
  /** The funder: the EOA behind the shed. */
  account: Address;
}

/** Multicall reads: [funded, account balance, account → poller allowance]. */
export function cowShedFundingReads({
  pollerScheduleId,
  orderUid,
  sellToken,
  account,
}: CowShedFundingSource) {
  return [
    {
      address: COMPOSABLE_COW_POLLER,
      abi: composableCowPollerAbi,
      functionName: "funded",
      args: [pollerScheduleId, orderDigestFromUid(orderUid)],
    },
    { address: sellToken, abi: erc20Abi, functionName: "balanceOf", args: [account] },
    {
      address: sellToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, COMPOSABLE_COW_POLLER],
    },
  ] as const;
}

/** True when the order isn't funded yet and the account's balance or allowance can't cover it. */
export function hasFundingShortfall(
  [funded, balance, allowance]: readonly [boolean, bigint, bigint],
  sellAmount: bigint
): boolean {
  return !funded && (balance < allowance ? balance : allowance) < sellAmount;
}
