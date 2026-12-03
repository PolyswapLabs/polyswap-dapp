import { erc20Abi, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { COMPOSABLE_COW, GPV2_SETTLEMENT, VAULT_RELAYER } from "@/shared/contracts";
import {
  COMPOSABLE_COW_POLLER,
  composableCowPollerAbi,
  orderDigestFromUid,
  type ShedOrderFunding,
} from "@/shared/cowShed";

const singleOrdersAbi = parseAbi([
  "function singleOrders(address owner, bytes32 orderHash) view returns (bool)",
]);
const filledAmountAbi = parseAbi(["function filledAmount(bytes orderUid) view returns (uint256)"]);

export interface ShedSnapshot {
  balances: Map<string, bigint>;
  orders: Map<string, ShedOrderFunding>;
  at: number;
}

interface DashboardFunds {
  /** null means covered or settled. A missing entry means the check was inconclusive. */
  fundingIssues: Map<string, string | null>;
  shedSnapshot: ShedSnapshot | null;
}

function balanceOf(address: Address, account: Address) {
  return { address, abi: erc20Abi, functionName: "balanceOf", args: [account] } as const;
}

function allowance(address: Address, account: Address, spender: Address) {
  return { address, abi: erc20Abi, functionName: "allowance", args: [account, spender] } as const;
}

function funded(scheduleId: Hex, uid: string) {
  return {
    address: COMPOSABLE_COW_POLLER,
    abi: composableCowPollerAbi,
    functionName: "funded",
    args: [scheduleId, orderDigestFromUid(uid)],
  } as const;
}

function filledAmount(uid: string) {
  return {
    address: GPV2_SETTLEMENT,
    abi: filledAmountAbi,
    functionName: "filledAmount",
    args: [uid as Hex],
  } as const;
}

function authorised(owner: Address, hash: Hex) {
  return {
    address: COMPOSABLE_COW,
    abi: singleOrdersAbi,
    functionName: "singleOrders",
    args: [owner, hash],
  } as const;
}

type Read = ReturnType<
  typeof balanceOf | typeof allowance | typeof funded | typeof filledAmount | typeof authorised
>;
type Value = boolean | bigint | undefined;

function fundingIssue(
  order: OrderViewModel,
  state: {
    alreadyFunded: Value;
    ownerBalance: Value;
    relayerAllowance: Value;
    accountBalance: Value;
    pollerAllowance: Value;
  }
): string | null | undefined {
  const isShed = order.ownerType === "cowshed";
  const owner = isShed ? "your CoW Shed" : "your Safe";
  const token = order.sellSymbol === "?" ? "sell token" : order.sellSymbol;
  const amount = order.sellAmountWei;
  const { alreadyFunded, ownerBalance, relayerAllowance, accountBalance, pollerAllowance } = state;
  if (typeof relayerAllowance === "bigint" && relayerAllowance < amount) {
    return `CoW's approval to spend ${token} from ${owner} is too low for this swap.`;
  }
  if (isShed && typeof alreadyFunded !== "boolean") return undefined;

  const needsPull = isShed && alreadyFunded === false;
  const balance = needsPull ? accountBalance : ownerBalance;
  if (typeof balance === "bigint" && balance < amount) {
    return `Insufficient ${token} balance in ${needsPull ? "your wallet" : owner}. Add funds to let this swap settle.`;
  }
  if (needsPull && typeof pollerAllowance === "bigint" && pollerAllowance < amount) {
    return `Your wallet's ${token} approval for the CoW Poller is too low for this swap.`;
  }
  if (
    typeof balance !== "bigint" ||
    typeof relayerAllowance !== "bigint" ||
    (needsPull && typeof pollerAllowance !== "bigint")
  ) {
    return undefined;
  }
  return null;
}

/** Reuses token, poller and settlement reads across the warnings and the withdrawal snapshot. */
export async function readDashboardFunds(
  client: Pick<PublicClient, "getBlock" | "multicall">,
  account: Address,
  shed: Address,
  triggeredOrders: readonly OrderViewModel[],
  shedOrders: readonly OrderViewModel[]
): Promise<DashboardFunds> {
  const contracts: Read[] = [];
  const indexByRead = new Map<string, number>();
  const add = (read: Read) => {
    const key = [read.address, read.functionName, ...read.args].join(":").toLowerCase();
    const index = indexByRead.get(key);
    if (index !== undefined) return index;
    const next = contracts.push(read) - 1;
    indexByRead.set(key, next);
    return next;
  };
  const checks = triggeredOrders.map((order) => {
    const { owner, sellToken, ownerType, orderUid, pollerScheduleId } = order;
    return {
      order,
      filled: orderUid ? add(filledAmount(orderUid)) : undefined,
      ownerBalance: add(balanceOf(sellToken, owner)),
      relayerAllowance: add(allowance(sellToken, owner, VAULT_RELAYER)),
      alreadyFunded:
        pollerScheduleId && orderUid ? add(funded(pollerScheduleId, orderUid)) : undefined,
      accountBalance: ownerType === "cowshed" ? add(balanceOf(sellToken, account)) : undefined,
      pollerAllowance:
        ownerType === "cowshed"
          ? add(allowance(sellToken, account, COMPOSABLE_COW_POLLER))
          : undefined,
    };
  });

  const shedBalances = new Map(
    shedOrders.map(({ sellToken }) => [sellToken.toLowerCase(), add(balanceOf(sellToken, shed))])
  );
  const reservations = shedOrders.flatMap((order) => {
    if (!order.orderHash) return [];
    const { pollerScheduleId, orderUid } = order;
    return [
      {
        order,
        authorised: add(authorised(shed, order.orderHash)),
        funded: pollerScheduleId && orderUid ? add(funded(pollerScheduleId, orderUid)) : undefined,
        filled: pollerScheduleId && orderUid ? add(filledAmount(orderUid)) : undefined,
      },
    ];
  });

  const fundingIssues = new Map<string, string | null>();
  if (contracts.length === 0) return { fundingIssues, shedSnapshot: null };
  // The balances and reservations for a withdrawal must be from the same block.
  const block = shedOrders.length > 0 ? await client.getBlock({ blockTag: "latest" }) : null;
  const results = await client.multicall({
    blockNumber: block?.number,
    allowFailure: true,
    batchSize: 8192,
    contracts,
  });
  const read = (index: number | undefined): Value =>
    index === undefined ? undefined : results[index]?.result;

  for (const check of checks) {
    const filled = read(check.filled);
    if (check.filled !== undefined && typeof filled !== "bigint") continue;
    const issue =
      typeof filled === "bigint" && filled > 0n
        ? null
        : fundingIssue(check.order, {
            alreadyFunded: read(check.alreadyFunded),
            ownerBalance: read(check.ownerBalance),
            relayerAllowance: read(check.relayerAllowance),
            accountBalance: read(check.accountBalance),
            pollerAllowance: read(check.pollerAllowance),
          });
    if (issue !== undefined) fundingIssues.set(check.order.id, issue);
  }

  if (!block) return { fundingIssues, shedSnapshot: null };
  const balances = new Map<string, bigint>();
  const orders = new Map<string, ShedOrderFunding>();
  for (const [token, index] of shedBalances) {
    const balance = read(index);
    if (typeof balance !== "bigint") return { fundingIssues, shedSnapshot: null };
    balances.set(token, balance);
  }
  for (const reservation of reservations) {
    const isAuthorised = read(reservation.authorised);
    const isFunded = read(reservation.funded);
    const filled = read(reservation.filled);
    if (
      typeof isAuthorised !== "boolean" ||
      (reservation.funded !== undefined && typeof isFunded !== "boolean") ||
      (reservation.filled !== undefined && typeof filled !== "bigint")
    ) {
      return { fundingIssues, shedSnapshot: null };
    }
    orders.set(reservation.order.id, {
      sellToken: reservation.order.sellToken,
      sellAmount: reservation.order.sellAmountWei,
      authorised: isAuthorised,
      funded: typeof isFunded === "boolean" ? isFunded : null,
      filled: typeof filled === "bigint" ? filled : null,
      validTo: Math.floor(reservation.order.endTime.getTime() / 1000),
    });
  }

  return { fundingIssues, shedSnapshot: { balances, orders, at: Number(block.timestamp) } };
}
