import { ContractFunctionExecutionError, type Abi, type Address, type Hex } from "viem";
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

export async function readOrderAuthorizations(
  orders: ReadonlyArray<{ owner: Address; orderHash: Hex }>
): Promise<Array<boolean | undefined>> {
  const contracts = orders.map(({ owner, orderHash }) => ({
    address: COMPOSABLE_COW,
    abi: composableCowAbi as Abi,
    functionName: "singleOrders",
    args: [owner, orderHash],
  }));
  const results = await getPublicClient().multicall({ contracts, allowFailure: true });
  return results.map(({ result }) => (typeof result === "boolean" ? result : undefined));
}

/** `failure` carries the same error `readContract` would throw for that order alone. */
export type TradeabilityResult = { status: "success" } | { status: "failure"; error: unknown };

const TRADEABILITY_FUNCTION = "getTradeableOrderWithSignature";

type TradeabilityRead = { owner: Address; params: ConditionalOrderParams };

function tradeabilityCall({ owner, params }: TradeabilityRead) {
  return {
    address: COMPOSABLE_COW,
    abi: composableCowAbi as Abi,
    functionName: TRADEABILITY_FUNCTION,
    args: [owner, params, "0x", []],
  } as const;
}

/**
 * An order whose own call reverted without data inside a batch that otherwise ran. All calls of
 * a batch share its gas, and an owner's fallback handler or swap guard can use it up, so this
 * may be a starved sibling rather than the order's own outcome. A failed batch request is not
 * one: its error names `aggregate3`, not the order's function.
 */
function mayBeStarved(error: unknown): boolean {
  if (!(error instanceof ContractFunctionExecutionError)) return false;
  if (error.functionName !== TRADEABILITY_FUNCTION) return false;
  const cause = error.cause as { raw?: unknown; data?: unknown } | undefined;
  const data = cause?.raw ?? cause?.data;
  return data === undefined || data === "0x";
}

/** Reads one order on its own, with the full gas budget of an `eth_call`. */
async function readAlone(order: TradeabilityRead): Promise<TradeabilityResult> {
  try {
    await getPublicClient().readContract(tradeabilityCall(order));
    return { status: "success" };
  } catch (error) {
    return { status: "failure", error };
  }
}

/**
 * Runs `getTradeableOrderWithSignature` for every order through Multicall3, one `eth_call` per
 * batch of orders. Each order's revert is reported for that order only, and a failed request
 * only fails the orders of its own batch. An order that reverted without data in a batch that
 * ran is read again on its own, so one gas-hungry owner can't leave its siblings unresolved.
 * Results come back in input order.
 */
export async function readOrdersTradeability(
  orders: ReadonlyArray<TradeabilityRead>
): Promise<TradeabilityResult[]> {
  const results: TradeabilityResult[] = [];
  for (let i = 0; i < orders.length; i += TRADEABILITY_BATCH_SIZE) {
    const batch = orders.slice(i, i + TRADEABILITY_BATCH_SIZE);
    const outcomes = await getPublicClient().multicall({
      allowFailure: true,
      // Size batches by order count above, not by viem's 1 KiB calldata default.
      batchSize: 0,
      contracts: batch.map(tradeabilityCall),
    });
    for (const [j, outcome] of outcomes.entries()) {
      if (outcome.status === "success") {
        results.push({ status: "success" });
      } else if (mayBeStarved(outcome.error)) {
        results.push(await readAlone(batch[j]!));
      } else {
        results.push({ status: "failure", error: outcome.error });
      }
    }
  }
  return results;
}
