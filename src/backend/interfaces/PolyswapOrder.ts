import type { Address, Hex } from "viem";
import type { ProtocolVersion } from "@/shared/polymarket/protocol";

export interface PolyswapOrderData {
  sellToken: string; // hex address
  buyToken: string; // hex address
  receiver: string; // hex address
  sellAmount: string; // uint256 as string
  minBuyAmount: string; // uint256 as string
  t0: string; // uint256 timestamp as string
  t: string; // uint256 timestamp as string
  polymarketOrderHash: string; // bytes32 hex string
  appData: string; // bytes32 hex string
  polymarketMakerAmount: string; // uint256 as string; "" for legacy V1 orders
}

export interface ConditionalOrderParams {
  handler: string; // address
  salt: string; // bytes32
  staticInput: string; // bytes (ABI-encoded)
}

/** `safe`: the Safe owns its orders. `cowshed`: an EOA's CoW Shed owns them. */
export type OrderOwnerType = "safe" | "cowshed";

/** Who owns an order on-chain, who acts for it and who receives the bought tokens. */
export interface OrderOwnership {
  /** ComposableCoW owner: the Safe itself, or the EOA's CoW Shed proxy. */
  owner: string;
  ownerType: OrderOwnerType;
  /** Wallet that created the order and lists it: the Safe, or the EOA behind the shed. */
  account: string;
  /** Recipient of the bought tokens, as committed in the order's staticInput. */
  receiver: string;
  /** ComposableCowPoller schedule funding a CoW Shed order at settlement; null for Safes. */
  pollerScheduleId: string | null;
}

export interface PolyswapOrderRecord extends OrderOwnership {
  orderHash: string;
  handler: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  minBuyAmount: string;
  startTime: number;
  endTime: number;
  polymarketOrderHash: string;
  appData: string;
  blockNumber: number;
  transactionHash: string;
  logIndex: number;
  createdAt: Date;
  salt?: string;
  polymarketMakerAmount?: string | null;
}

// Database interface for the polyswap_orders table
export interface PolyswapOrderRow {
  id: number;
  order_hash: string | null;
  /** See `OrderOwnership` for the meaning of the ownership columns. */
  owner: string;
  owner_type: OrderOwnerType;
  account: string;
  receiver: string;
  poller_schedule_id: string | null;
  handler: string;
  sell_token: string;
  buy_token: string;
  sell_amount: string;
  min_buy_amount: string;
  start_time: Date;
  end_time: Date;
  polymarket_order_hash: string;
  app_data: string;
  block_number: number;
  transaction_hash: string;
  log_index: number;
  market_id: string | null;
  outcome_selected: string | null; // Selected outcome index
  bet_percentage: number | null; // Bet percentage (0-100)
  status: "draft" | "live" | "filled" | "canceled" | "errored" | "expired";
  order_uid: string | null; // CoW Protocol order UID
  salt: string | null;
  explicit_deadline: boolean;
  polymarket_maker_amount: string | null;
  sentinel_id: number | null;
  last_error_name: string | null;
  last_error_reason: string | null;
  last_error_retry_at: string | null; // BIGINT, serialized as a string
  last_checked_at: Date | null;
  cow_order_status: "presignaturePending" | "open" | "fulfilled" | "cancelled" | "expired" | null;
  filled_at: Date | null;
  gate_opened_at: Date | null;
  sentinel_filled_at?: Date | null;
  sentinel_status?: PolymarketSentinelStatus | null;
  actual_sell_amount: string | null;
  actual_buy_amount: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Public order shape returned by the API. It intentionally excludes backend
 * execution details such as the sentinel id, Polymarket hash, handler, salt,
 * appData, transaction metadata, and internal timestamps.
 */
export interface PublicPolyswapOrder {
  id: number;
  order_hash: string | null;
  owner: string;
  owner_type: OrderOwnerType;
  poller_schedule_id: string | null;
  sell_token: string;
  buy_token: string;
  sell_amount: string;
  start_time: string;
  end_time: string;
  market_id: string | null;
  outcome_selected: string | null;
  bet_percentage: number | null;
  status: PolyswapOrderRow["status"];
  order_uid: string | null;
  last_error_reason: string | null;
  last_error_retry_at: string | null;
  filled_at: string | null;
  gate_opened_at: string | null;
  trigger_matched_at: string | null;
  actual_sell_amount: string | null;
  actual_buy_amount: string | null;
  /** When the order (or its draft) was recorded: tells a fresh draft from a stalled one. */
  created_at: string;
}

/** A transaction as serialised by the API (`value` is a decimal wei string). */
export interface ApiTxCall {
  to: Address;
  data: Hex;
  value: string;
}

/** Safe wallets own their orders and authorise them with one Safe transaction. */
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
 * sell amount stays in the wallet until the ComposableCowPoller pulls it at settlement.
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

/** Response of `POST /api/polyswap/orders`, discriminated by `kind`. */
export type CreateOrderResponse = {
  orderId: number;
  polymarketOrderHash: string;
  orderHash: string;
  sellToken: Address;
  sellAmount: string;
} & (SafeOrderTxs | CowShedOrderTxs);

export type PolymarketSentinelStatus =
  | "prepared"
  | "activating"
  | "live"
  | "filled"
  | "canceled"
  | "failed";

export interface PolymarketSentinelRow {
  id: number;
  market_id: string;
  token_id: string;
  outcome_selected: string;
  price_cents: number;
  neg_risk: boolean;
  protocol_version: ProtocolVersion;
  exchange_address: string | null;
  signed_order_format: string;
  post_only: boolean;
  epoch: number;
  polymarket_order_hash: string;
  polymarket_maker_amount: string;
  signed_order: unknown;
  expiration: Date;
  status: PolymarketSentinelStatus;
  activation_tx_hash: string | null;
  last_error: string | null;
  activated_at: Date | null;
  filled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// Input interface for recording a sold position
export interface SoldPositionInput {
  assetId: string;
  protocolVersion: ProtocolVersion;
  conditionId: string;
  size: number | string;
  sellPrice: number;
  currentPrice: number;
  orderId: string;
  marketTitle: string;
  outcome: string;
}
