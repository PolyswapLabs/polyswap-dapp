"use client";

import { useQuery } from "@tanstack/react-query";
import { useAccount, usePublicClient } from "wagmi";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { cowShedFundingReads, hasFundingShortfall } from "@/shared/cowShed";

/**
 * Whether a live CoW Shed order can still be funded: false for Safe orders. Funds the poller
 * already pulled into the shed are handled at the shed level (`useCowShedFunds`).
 */
export function useCowShedOrderFunds(order: OrderViewModel | null) {
  const { address: account } = useAccount();
  const publicClient = usePublicClient();
  const source =
    order?.ownerType === "cowshed" && order.orderUid && order.pollerScheduleId && account
      ? { ...order, orderUid: order.orderUid, pollerScheduleId: order.pollerScheduleId, account }
      : null;

  const query = useQuery({
    queryKey: ["cowShedOrderFunding", order?.id, account],
    enabled: Boolean(publicClient && source),
    refetchInterval: 30_000,
    queryFn: async (): Promise<boolean> => {
      if (!publicClient || !source) return false;
      const funding = await publicClient.multicall({
        allowFailure: false,
        contracts: cowShedFundingReads(source),
      });
      return hasFundingShortfall(funding, source.sellAmountWei);
    },
  });

  /** The order isn't funded yet and the wallet's balance or poller allowance no longer covers it. */
  return { fundingShortfall: query.data ?? false };
}
