"use client";

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { erc20Abi, parseAbi, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { COMPOSABLE_COW, GPV2_SETTLEMENT } from "@/shared/contracts";
import {
  COMPOSABLE_COW_POLLER,
  composableCowPollerAbi,
  cowShedAddress,
  orderDigestFromUid,
  reservedInShed,
  withdrawableFromShed,
  type ShedOrderFunding,
} from "@/shared/cowShed";

const singleOrdersAbi = parseAbi([
  "function singleOrders(address owner, bytes32 orderHash) view returns (bool)",
]);
const filledAmountAbi = parseAbi(["function filledAmount(bytes orderUid) view returns (uint256)"]);

/** One sell token held by the account's CoW Shed. */
export interface ShedTokenFunds {
  token: Address;
  symbol: string;
  decimals: number;
  balance: bigint;
  /** What the account can take back: the balance beyond what live orders still need. */
  withdrawable: bigint;
}

export interface ShedSnapshot {
  balances: Map<string, bigint>;
  /** Funding state of each order, by order id. */
  orders: Map<string, ShedOrderFunding>;
  /** Timestamp of the snapshot's block (seconds), used to check order expiry. */
  at: number;
}

const tokenKey = (token: Address) => token.toLowerCase();

/**
 * What can leave the shed of `token`: its balance beyond what live orders need. With
 * `excludeOrderId`, that order's own reservation is released too, as when it is being removed.
 */
export function shedWithdrawable(
  snapshot: ShedSnapshot,
  token: Address,
  excludeOrderId?: string
): bigint {
  const orders = [...snapshot.orders].filter(([id]) => id !== excludeOrderId).map(([, o]) => o);
  return withdrawableFromShed(
    snapshot.balances.get(tokenKey(token)) ?? 0n,
    reservedInShed(orders, token, snapshot.at)
  );
}

/**
 * The connected EOA's CoW Shed funds, per sell token of its orders: what it holds and what can
 * be withdrawn without touching what live orders still need. Funds stay recoverable whatever
 * happened to the order they were pulled for (removed, expired, never settled).
 */
export function useCowShedFunds(account: Address | undefined, orders: readonly OrderViewModel[]) {
  const publicClient = usePublicClient();
  const shed = account ? cowShedAddress(account) : undefined;
  const shedOrders = useMemo(
    () =>
      shed
        ? orders.filter(
            (o) => o.ownerType === "cowshed" && o.owner.toLowerCase() === shed.toLowerCase()
          )
        : [],
    [orders, shed]
  );
  const tokens = useMemo(() => {
    const byToken = new Map<string, { token: Address; symbol: string; decimals: number }>();
    for (const o of shedOrders) {
      byToken.set(tokenKey(o.sellToken), {
        token: o.sellToken,
        symbol: o.sellSymbol,
        decimals: o.sellDecimals,
      });
    }
    return [...byToken.values()];
  }, [shedOrders]);

  const query = useQuery({
    queryKey: [
      "cowShedFunds",
      shed,
      shedOrders.map((o) => `${o.id}:${o.orderHash}:${o.orderUid}`).join(","),
    ],
    enabled: Boolean(publicClient && shed && shedOrders.length > 0),
    refetchInterval: 30_000,
    queryFn: async (): Promise<ShedSnapshot> => {
      if (!publicClient || !shed) throw new Error("No wallet connected.");
      // A fill can change both the balance and the reservation in the same block.
      const { number: blockNumber, timestamp } = await publicClient.getBlock({
        blockTag: "latest",
      });
      const balances = await publicClient.multicall({
        blockNumber,
        allowFailure: false,
        contracts: tokens.map(({ token }) => ({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [shed],
        })),
      });
      const onChain = shedOrders.filter((o) => o.orderHash);
      const reads = await publicClient.multicall({
        blockNumber,
        allowFailure: false,
        contracts: onChain.flatMap((o) => {
          const authorised = {
            address: COMPOSABLE_COW,
            abi: singleOrdersAbi,
            functionName: "singleOrders",
            args: [shed, o.orderHash as Hex],
          } as const;
          if (!o.orderUid || !o.pollerScheduleId) return [authorised];
          return [
            authorised,
            {
              address: COMPOSABLE_COW_POLLER,
              abi: composableCowPollerAbi,
              functionName: "funded",
              args: [o.pollerScheduleId, orderDigestFromUid(o.orderUid)],
            } as const,
            {
              address: GPV2_SETTLEMENT,
              abi: filledAmountAbi,
              functionName: "filledAmount",
              args: [o.orderUid as Hex],
            } as const,
          ];
        }),
      });
      const funding = new Map<string, ShedOrderFunding>();
      let i = 0;
      for (const o of onChain) {
        const authorised = reads[i++] as boolean;
        const known = Boolean(o.orderUid && o.pollerScheduleId);
        const funded = known ? (reads[i++] as boolean) : null;
        const filled = known ? (reads[i++] as bigint) : null;
        funding.set(o.id, {
          sellToken: o.sellToken,
          sellAmount: o.sellAmountWei,
          authorised,
          funded,
          filled,
          validTo: Math.floor(o.endTime.getTime() / 1000),
        });
      }
      return {
        balances: new Map(tokens.map(({ token }, j) => [tokenKey(token), balances[j] as bigint])),
        orders: funding,
        at: Number(timestamp),
      };
    },
  });

  const snapshot = query.data;
  const funds: ShedTokenFunds[] = useMemo(
    () =>
      snapshot
        ? tokens.map((t) => ({
            ...t,
            balance: snapshot.balances.get(tokenKey(t.token)) ?? 0n,
            withdrawable: shedWithdrawable(snapshot, t.token),
          }))
        : [],
    [snapshot, tokens]
  );

  const { refetch } = query;
  /** Re-reads the chain, then what can be withdrawn of `token` right now. */
  const freshWithdrawable = useCallback(
    async (token: Address): Promise<bigint> => {
      const { data } = await refetch();
      return data ? shedWithdrawable(data, token) : 0n;
    },
    [refetch]
  );
  /**
   * Re-reads the chain, then what the shed can return of the order's sell token once the order
   * is removed: its own funds (if pulled) and any other stranded ones, never what other live
   * orders still need.
   */
  const freshRefundOnRemoval = useCallback(
    async (order: OrderViewModel): Promise<bigint> => {
      const { data } = await refetch();
      return data ? shedWithdrawable(data, order.sellToken, order.id) : 0n;
    },
    [refetch]
  );

  return { shed, funds, shedOrders, freshWithdrawable, freshRefundOnRemoval, refetch };
}
