import { isHash, parseEventLogs } from "viem";
import type { PolyswapOrderRow } from "@/backend/interfaces/PolyswapOrder";
import { TRADE_EVENT } from "@/backend/listener/events";
import { handleTrade } from "@/backend/listener/handlers/trade";
import { createLogger } from "@/backend/logger";
import { getPublicClient } from "@/backend/rpc/clients";
import { DEFAULT_API_BASE } from "@/backend/services/cowAppDataService";
import { orderRepository } from "@/backend/db/orderRepository";
import { storeDbOrderUid } from "@/backend/services/orderUidCalculationService";
import { GPV2_SETTLEMENT } from "@/shared/contracts";

const log = createLogger("order-health");

const ORDER_STATUS_BY_COW_STATUS = new Map<string, PolyswapOrderRow["status"]>([
  ["expired", "expired"],
  ["cancelled", "canceled"],
]);

// Compute + persist the CoW UID when missing (event-time and backfill may have skipped it).
async function ensureOrderUid(order: PolyswapOrderRow): Promise<string | null> {
  if (order.order_uid) return order.order_uid;
  if (!order.order_hash || !order.handler) return null;
  try {
    const uid = await storeDbOrderUid(getPublicClient(), order, order.order_hash);
    log.info(`recovered missing order_uid ${uid} for order ${order.id}`);
    return uid;
  } catch (err) {
    log.warn(
      `could not compute order_uid for order ${order.id}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return null;
  }
}

async function fetchCowOrderStatus(
  order: PolyswapOrderRow,
  orderUid: string
): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(`${DEFAULT_API_BASE}/api/v1/orders/${orderUid}`, {
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    log.warn(`cow.fi fetch failed for order ${order.id}`, err);
    return null;
  }
  // Not yet indexed by CoW — common right after creation; not an error.
  if (res.status === 404) return null;
  if (!res.ok) {
    log.warn(`cow.fi returned ${res.status} for order ${order.id}`);
    return null;
  }
  const json: unknown = await res.json();
  if (typeof json !== "object" || json === null) return null;
  const status = (json as { status?: unknown }).status;
  return typeof status === "string" ? status : null;
}

/** Use the same settlement path if the orderbook saw a Trade the WebSocket missed. */
async function recoverCowTrade(orderUid: string): Promise<void> {
  const res = await fetch(`${DEFAULT_API_BASE}/api/v1/trades?orderUid=${orderUid}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return;
  const trades: unknown = await res.json();
  if (!Array.isArray(trades)) return;
  const client = getPublicClient();
  for (const trade of trades) {
    const hash: unknown = trade?.txHash;
    if (typeof hash !== "string" || !isHash(hash)) continue;
    const receipt = await client.getTransactionReceipt({ hash });
    const logs = parseEventLogs({
      abi: [TRADE_EVENT],
      logs: receipt.logs.filter(
        ({ address }) => address.toLowerCase() === GPV2_SETTLEMENT.toLowerCase()
      ),
    });
    const match = logs.find(({ args }) => args.orderUid.toLowerCase() === orderUid.toLowerCase());
    if (match && (await handleTrade(match))) return;
  }
}

// Sync the CoW orderbook status onto our row (fill/expiry/cancel), recovering the UID if missing.
export async function syncCowOrderStatus(order: PolyswapOrderRow): Promise<void> {
  const orderUid = await ensureOrderUid(order);
  if (!orderUid) return;

  const cowStatus = await fetchCowOrderStatus(order, orderUid);
  if (cowStatus === null) return;

  await orderRepository.setCowOrderStatus(order.id, cowStatus);

  if (cowStatus === "fulfilled") {
    await recoverCowTrade(orderUid);
    return;
  }
  const orderStatus = ORDER_STATUS_BY_COW_STATUS.get(cowStatus);
  if (orderStatus) await orderRepository.updateLiveOrderStatus(order.id, orderStatus);
}
