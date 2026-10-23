import type { Address } from "viem";
import { type DatabaseMarket } from "../backend/interfaces/Database";
import { type PublicPolyswapOrder } from "../backend/interfaces/PolyswapOrder";
import type { ApiTxCall } from "./tx";

// ---------------------------------------------------------------------------
// PolySwap Order types (consolidated POST /polyswap/orders)
// ---------------------------------------------------------------------------

export interface CreatePolyswapOrderRequest {
  sellToken: Address;
  buyToken: Address;
  sellAmount: string;
  minBuyAmount?: string;
  selectedOutcome: string;
  betPercentage: number;
  startDate?: string;
  deadline?: string;
  marketId: string;
  owner: Address;
}

/** Safe wallets own their orders and sign one Safe transaction. */
export interface SafeOrderTxs {
  kind: "safe";
  tx: ApiTxCall;
  batchTx: ApiTxCall[];
  /**
   * Self-call that installs CoW's ExtensibleFallbackHandler on a fresh Safe.
   * Null when the Safe already has the right handler (or detection failed).
   * When present, prepend to whichever calls are submitted so the very first
   * order leaves the Safe fully provisioned.
   */
  fallbackSetupTx: ApiTxCall | null;
  vaultRelayer: Address;
}

/**
 * Regular wallets (EOAs): the order is owned by the wallet's CoW Shed and the
 * sell amount stays in the wallet until the ComposableCowPoller pulls it at
 * settlement.
 */
export interface CowShedOrderTxs {
  kind: "cowshed";
  shed: Address;
  shedDeployed: boolean;
  poller: Address;
  /** Wallet → poller allowance; null when the current allowance already covers the order. */
  approvalTx: ApiTxCall | null;
  /** Registers the funding schedule and creates the order through the shed. */
  setupTx: ApiTxCall;
}

export type CreatePolyswapOrderResponse = {
  orderId: number;
  polymarketOrderHash: string;
  orderHash: string;
  sellToken: Address;
  sellAmount: string;
} & (SafeOrderTxs | CowShedOrderTxs);

interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isApiTxCall(value: unknown): value is ApiTxCall {
  return (
    isRecord(value) &&
    typeof value.to === "string" &&
    typeof value.data === "string" &&
    typeof value.value === "string"
  );
}

function isCreateOrderSuccess(
  json: unknown
): json is ApiSuccessEnvelope<CreatePolyswapOrderResponse> {
  if (!isRecord(json)) return false;
  if (json.success !== true) return false;
  if (!isRecord(json.data)) return false;
  const d = json.data;
  const hasBase =
    typeof d.orderId === "number" &&
    typeof d.polymarketOrderHash === "string" &&
    typeof d.orderHash === "string" &&
    typeof d.sellToken === "string" &&
    typeof d.sellAmount === "string";
  if (!hasBase) return false;
  if (d.kind === "cowshed") {
    return (
      typeof d.shed === "string" &&
      typeof d.shedDeployed === "boolean" &&
      typeof d.poller === "string" &&
      (d.approvalTx === null || isApiTxCall(d.approvalTx)) &&
      isApiTxCall(d.setupTx)
    );
  }
  return (
    d.kind === "safe" &&
    isApiTxCall(d.tx) &&
    Array.isArray(d.batchTx) &&
    d.batchTx.every(isApiTxCall) &&
    (d.fallbackSetupTx === null || isApiTxCall(d.fallbackSetupTx)) &&
    typeof d.vaultRelayer === "string"
  );
}

export function readApiErrorMessage(json: unknown): string | undefined {
  if (!isRecord(json)) return undefined;
  const message = typeof json.message === "string" ? json.message : undefined;
  const error = typeof json.error === "string" ? json.error : undefined;
  const errorId = typeof json.errorId === "string" ? json.errorId : undefined;
  const text = message ?? error;
  return text && errorId ? `${text} Error ID: ${errorId}` : text;
}

function isSuccessEnvelope(value: unknown): value is { success: true } {
  return isRecord(value) && value.success === true;
}

class ApiService {
  private baseUrl = "/api"; // Use relative paths for Next.js API routes

  private async fetchApi(
    endpoint: string,
    params?: Record<string, string | number>
  ): Promise<unknown> {
    const fullPath = `${this.baseUrl}${endpoint}`;
    const url = new URL(fullPath, window.location.origin);

    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          url.searchParams.append(key, String(value));
        }
      });
    }

    const response = await fetch(url.toString());
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    return response.json();
  }

  async getMarketBySlug(
    slug: string,
    opts: { track?: boolean } = {}
  ): Promise<DatabaseMarket | null> {
    const url = `${this.baseUrl}/markets/${encodeURIComponent(slug)}${opts.track ? "?track=1" : ""}`;
    const response = await fetch(url);
    if (response.status === 404) return null;
    const json: unknown = await response.json();
    if (!response.ok) {
      throw new Error(readApiErrorMessage(json) ?? `HTTP ${response.status}`);
    }
    if (!isRecord(json) || json.success !== true || !isRecord(json.data)) {
      throw new Error("Invalid market response");
    }
    return json.data as unknown as DatabaseMarket;
  }

  // ---------------------------------------------------------------------------
  // PolySwap Order flow
  // ---------------------------------------------------------------------------

  async createPolyswapOrder(
    body: CreatePolyswapOrderRequest
  ): Promise<CreatePolyswapOrderResponse> {
    const response = await fetch(`${this.baseUrl}/polyswap/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json: unknown = await response.json();
    if (!response.ok || !isCreateOrderSuccess(json)) {
      const message = readApiErrorMessage(json) ?? `HTTP ${response.status}`;
      throw new Error(message);
    }
    return json.data;
  }

  async getOrdersByOwner(
    ownerAddress: string,
    limit: number = 100,
    offset: number = 0
  ): Promise<{
    success: boolean;
    data?: PublicPolyswapOrder[];
    count?: number;
    pagination?: { limit: number; offset: number; hasMore: boolean };
    message?: string;
    error?: string;
  }> {
    const params = new URLSearchParams({ limit: limit.toString(), offset: offset.toString() });
    const response = await fetch(`${this.baseUrl}/polyswap/orders/${ownerAddress}?${params}`);
    const json: unknown = await response.json();
    if (!response.ok || !isRecord(json)) {
      throw new Error(readApiErrorMessage(json) ?? `HTTP ${response.status}`);
    }
    return json as {
      success: boolean;
      data?: PublicPolyswapOrder[];
      count?: number;
      pagination?: { limit: number; offset: number; hasMore: boolean };
      message?: string;
      error?: string;
    };
  }

  /**
   * Off-chain draft cancellation: DELETEs the row.
   * Auth: EIP-191 message signed via useSignAction("cancel_draft", String(orderId)).
   */
  async deleteDraftOrder(orderId: number, signature: string, timestamp: number): Promise<void> {
    const res = await fetch(`${this.baseUrl}/polyswap/orders/id/${orderId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature, timestamp }),
    });
    const json: unknown = await res.json();
    if (!res.ok || !isSuccessEnvelope(json)) {
      throw new Error(readApiErrorMessage(json) ?? `HTTP ${res.status}`);
    }
  }

  /**
   * Server-side finalisation after the on-chain ComposableCoW.remove(orderHash)
   * has been confirmed. Auth: EIP-191 message signed via
   * useSignAction("notify_remove", String(orderId)).
   */
  async notifyRemoveOrder(orderId: number, signature: string, timestamp: number): Promise<void> {
    const res = await fetch(`${this.baseUrl}/polyswap/orders/id/${orderId}/notify-remove`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature, timestamp }),
    });
    const json: unknown = await res.json();
    if (!res.ok || !isSuccessEnvelope(json)) {
      throw new Error(readApiErrorMessage(json) ?? `HTTP ${res.status}`);
    }
  }
}

export const apiService = new ApiService();
