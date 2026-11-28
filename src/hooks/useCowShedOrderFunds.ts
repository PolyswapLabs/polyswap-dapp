"use client";

import { useQuery } from "@tanstack/react-query";
import { erc20Abi, parseAbi, type Hex } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { COMPOSABLE_COW, GPV2_SETTLEMENT } from "@/shared/contracts";
import { cowShedFundingReads, hasFundingShortfall } from "@/shared/cowShed";

const singleOrdersAbi = parseAbi([
  "function singleOrders(address owner, bytes32 orderHash) view returns (bool)",
]);
const filledAmountAbi = parseAbi(["function filledAmount(bytes orderUid) view returns (uint256)"]);

export interface CowShedOrderFunds {
  /**
   * Sell tokens the poller already pulled into the shed for this order while it never settled.
   * They are returned to the wallet together with the order's removal, which can only happen
   * once, so the same funds are never claimed twice.
   */
  refund: bigint;
  /** The order isn't funded yet and the wallet's balance or poller allowance no longer covers it. */
  fundingShortfall: boolean;
}

const NONE: CowShedOrderFunds = { refund: 0n, fundingShortfall: false };

/** On-chain funding state of a CoW Shed order (`NONE` for Safe orders). */
export function useCowShedOrderFunds(order: OrderViewModel | null) {
  const { address: account } = useAccount();
  const publicClient = usePublicClient();
  const shedOrder =
    order?.ownerType === "cowshed" && order.orderHash && order.orderUid && order.pollerScheduleId
      ? {
          ...order,
          orderHash: order.orderHash,
          orderUid: order.orderUid as Hex,
          pollerScheduleId: order.pollerScheduleId,
        }
      : null;

  const query = useQuery({
    queryKey: ["cowShedOrderFunds", order?.id, account],
    enabled: Boolean(publicClient && account && shedOrder),
    refetchInterval: 30_000,
    queryFn: async (): Promise<CowShedOrderFunds> => {
      if (!publicClient || !account || !shedOrder) return NONE;
      const [authorised, filled, shedBalance, ...funding] = await publicClient.multicall({
        allowFailure: false,
        contracts: [
          {
            address: COMPOSABLE_COW,
            abi: singleOrdersAbi,
            functionName: "singleOrders",
            args: [shedOrder.owner, shedOrder.orderHash],
          },
          {
            address: GPV2_SETTLEMENT,
            abi: filledAmountAbi,
            functionName: "filledAmount",
            args: [shedOrder.orderUid],
          },
          {
            address: shedOrder.sellToken,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [shedOrder.owner],
          },
          ...cowShedFundingReads({ ...shedOrder, account }),
        ],
      });
      const [funded] = funding;
      const refundable = authorised && funded && filled === 0n;
      return {
        refund: refundable ? minBigInt(shedOrder.sellAmountWei, shedBalance) : 0n,
        fundingShortfall: hasFundingShortfall(funding, shedOrder.sellAmountWei),
      };
    },
  });

  return { ...(query.data ?? NONE), refetch: query.refetch };
}

function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
