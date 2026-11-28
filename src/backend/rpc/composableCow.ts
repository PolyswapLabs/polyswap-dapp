import type { Abi, Address, Hex } from "viem";
import composableCowAbi from "@/abi/composableCoW.json";
import type { ConditionalOrderParams } from "@/backend/interfaces/PolyswapOrder";
import { getPublicClient } from "@/backend/rpc/clients";
import { COMPOSABLE_COW } from "@/shared/contracts";

/**
 * Reads `singleOrders[owner][hash]`: true after create, false after remove.
 * Null when the node answers with anything but a bool.
 */
export async function isSingleOrderAuthed(owner: Address, hash: Hex): Promise<boolean | null> {
  const authed = await getPublicClient().readContract({
    address: COMPOSABLE_COW,
    abi: composableCowAbi,
    functionName: "singleOrders",
    args: [owner, hash],
  });
  return typeof authed === "boolean" ? authed : null;
}

/** Orders per `eth_call`: keeps each Multicall3 batch far below node gas caps. */
const TRADEABILITY_BATCH_SIZE = 50;

/** `failure` carries the same error `readContract` would throw for that order alone. */
export type TradeabilityResult = { status: "success" } | { status: "failure"; error: unknown };

/**
 * Runs `getTradeableOrderWithSignature` for every order through Multicall3, one `eth_call` per
 * batch of orders. Each order's revert is reported for that order only, and a failed request
 * only fails the orders of its own batch. Results come back in input order.
 */
export async function readOrdersTradeability(
  orders: ReadonlyArray<{ owner: Address; params: ConditionalOrderParams }>
): Promise<TradeabilityResult[]> {
  const results: TradeabilityResult[] = [];
  for (let i = 0; i < orders.length; i += TRADEABILITY_BATCH_SIZE) {
    const batch = orders.slice(i, i + TRADEABILITY_BATCH_SIZE);
    const outcomes = await getPublicClient().multicall({
      allowFailure: true,
      // Size batches by order count above, not by viem's 1 KiB calldata default.
      batchSize: 0,
      contracts: batch.map(({ owner, params }) => ({
        address: COMPOSABLE_COW,
        abi: composableCowAbi as Abi,
        functionName: "getTradeableOrderWithSignature",
        args: [owner, params, "0x", []],
      })),
    });
    for (const outcome of outcomes) {
      results.push(
        outcome.status === "success"
          ? { status: "success" }
          : { status: "failure", error: outcome.error }
      );
    }
  }
  return results;
}
