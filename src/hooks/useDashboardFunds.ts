"use client";

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Address } from "viem";
import { polygon } from "viem/chains";
import { usePublicClient } from "wagmi";
import { readDashboardFunds, type ShedSnapshot } from "@/client/orders/dashboardFunds";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { cowShedAddress, reservedInShed, withdrawableFromShed } from "@/shared/cowShed";

const FUNDING_REFRESH_MS = 30_000;

/** One sell token held by the account's CoW Shed. */
export interface ShedTokenFunds {
  token: Address;
  symbol: string;
  decimals: number;
  balance: bigint;
  /** What the account can take back: the balance beyond what live orders still need. */
  withdrawable: bigint;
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
 * Funding issues for the connected wallet's triggered swaps, and the CoW Shed funds that wallet
 * can recover. Both use a shared Polygon read while the dashboard is visible.
 */
export function useDashboardFunds(account: Address | undefined, orders: readonly OrderViewModel[]) {
  const publicClient = usePublicClient({ chainId: polygon.id });
  const queryClient = useQueryClient();
  const shed = useMemo(() => (account ? cowShedAddress(account) : undefined), [account]);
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

  const triggeredOrders = orders.filter(
    (order) =>
      order.phase === "live" &&
      (order.triggerMatchedAt || order.gateOpenedAt) &&
      order.endTime.getTime() > Date.now() &&
      order.owner.toLowerCase() ===
        (order.ownerType === "safe" ? account?.toLowerCase() : shed?.toLowerCase())
  );
  const queryKey = [
    "dashboardFunds",
    account?.toLowerCase(),
    triggeredOrders.map((o) => [o.id, o.orderUid, o.pollerScheduleId, o.sellSymbol]),
    shedOrders.map((o) => [o.id, o.orderHash, o.orderUid, o.pollerScheduleId, o.phase]),
  ] as const;
  const query = useQuery({
    queryKey,
    enabled: Boolean(publicClient && account && (triggeredOrders.length || shedOrders.length)),
    staleTime: FUNDING_REFRESH_MS,
    refetchInterval: FUNDING_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: false,
    queryFn: async () => {
      if (!publicClient || !account || !shed) throw new Error("No wallet connected.");
      const state = await readDashboardFunds(
        publicClient,
        account,
        shed,
        triggeredOrders,
        shedOrders
      );
      const cached = queryClient.getQueryData<typeof state>(queryKey);
      for (const order of triggeredOrders) {
        const previousIssue = cached?.fundingIssues.get(order.id);
        if (previousIssue && !state.fundingIssues.has(order.id)) {
          state.fundingIssues.set(order.id, previousIssue);
        }
      }
      return state;
    },
  });

  const snapshot = query.data?.shedSnapshot;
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
      const { data } = await refetch({ throwOnError: true });
      return data?.shedSnapshot ? shedWithdrawable(data.shedSnapshot, token) : 0n;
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
      const { data, isSuccess } = await refetch();
      return isSuccess && data?.shedSnapshot
        ? shedWithdrawable(data.shedSnapshot, order.sellToken, order.id)
        : 0n;
    },
    [refetch]
  );

  return {
    fundingIssues: query.data?.fundingIssues,
    shedFunds: { shed, funds, shedOrders, freshWithdrawable, freshRefundOnRemoval, refetch },
  };
}

export type ShedFunds = ReturnType<typeof useDashboardFunds>["shedFunds"];
