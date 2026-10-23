"use client";

import { useQuery } from "@tanstack/react-query";
import { erc20Abi, parseAbi, type Address } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import type { OrderViewModel } from "@/hooks/useOrders";
import { COMPOSABLE_COW } from "@/hooks/useRemoveOrder";
import { COMPOSABLE_COW_POLLER, composableCowPollerAbi, orderDigestFromUid } from "@/lib/cowShed";

/** CoW Protocol settlement: same address on every chain. */
const GPV2_SETTLEMENT: Address = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";

const singleOrdersAbi = parseAbi([
  "function singleOrders(address owner, bytes32 orderHash) view returns (bool)",
]);
const filledAmountAbi = parseAbi(["function filledAmount(bytes orderUid) view returns (uint256)"]);

export interface CowShedOrderFunds {
  /**
   * Sell tokens the poller already pulled into the shed for this order while it
   * never settled. Returned to the wallet together with the order's removal,
   * which can only happen once, so the same funds are never claimed twice.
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
  const { orderHash, orderUid, pollerScheduleId } = order ?? {};
  const enabled = Boolean(
    publicClient &&
    account &&
    order?.ownerType === "cowshed" &&
    orderHash &&
    orderUid &&
    pollerScheduleId
  );

  const query = useQuery({
    queryKey: ["cowShedOrderFunds", order?.id, account],
    enabled,
    refetchInterval: 30_000,
    queryFn: async (): Promise<CowShedOrderFunds> => {
      if (!publicClient || !account || !order || !orderHash || !orderUid || !pollerScheduleId) {
        return NONE;
      }
      const [authorised, funded, filled, shedBalance, balance, allowance] =
        await publicClient.multicall({
          allowFailure: false,
          contracts: [
            {
              address: COMPOSABLE_COW,
              abi: singleOrdersAbi,
              functionName: "singleOrders",
              args: [order.owner, orderHash],
            },
            {
              address: COMPOSABLE_COW_POLLER,
              abi: composableCowPollerAbi,
              functionName: "funded",
              args: [pollerScheduleId, orderDigestFromUid(orderUid)],
            },
            {
              address: GPV2_SETTLEMENT,
              abi: filledAmountAbi,
              functionName: "filledAmount",
              args: [orderUid as `0x${string}`],
            },
            {
              address: order.sellToken,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [order.owner],
            },
            { address: order.sellToken, abi: erc20Abi, functionName: "balanceOf", args: [account] },
            {
              address: order.sellToken,
              abi: erc20Abi,
              functionName: "allowance",
              args: [account, COMPOSABLE_COW_POLLER],
            },
          ],
        });
      const min = (a: bigint, b: bigint) => (a < b ? a : b);
      return {
        refund: authorised && funded && filled === 0n ? min(order.sellAmountWei, shedBalance) : 0n,
        fundingShortfall: !funded && min(balance, allowance) < order.sellAmountWei,
      };
    },
  });

  return { ...(query.data ?? NONE), refetch: query.refetch };
}
