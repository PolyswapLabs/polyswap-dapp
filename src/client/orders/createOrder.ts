import { encodeFunctionData, erc20Abi, maxUint256, type Address } from "viem";
import type { CowShedOrderTxs, SafeOrderTxs } from "@/backend/interfaces/PolyswapOrder";
import type { Expiry, Slippage } from "@/hooks/useCreateOrderForm";
import { toTxCall, type TxCall } from "@/client/tx";
import { DAY_MS } from "@/utils/time";
import { COMPOSABLE_COW_POLLER } from "@/shared/cowShed";
import { buildSafeCowSetup, safeCowSetupAction } from "@/shared/safeCowSetup";

export const EXPIRY_OPTIONS: ReadonlyArray<{
  value: Expiry;
  label: string;
  recapLabel: string;
  days: number | null;
}> = [
  { value: "7d", label: "7 days", recapLabel: "in 7 days", days: 7 },
  { value: "30d", label: "30 days", recapLabel: "in 30 days", days: 30 },
  {
    value: "until-resolution",
    label: "Until market resolves",
    recapLabel: "when the market resolves",
    days: null,
  },
];

export function expiryRecapLabel(expiry: Expiry): string {
  return EXPIRY_OPTIONS.find((o) => o.value === expiry)?.recapLabel ?? "when the market resolves";
}

/** ISO deadline for a fixed duration; an order open until resolution sends none. */
export function deadlineFromExpiry(expiry: Expiry, now = Date.now()): string | undefined {
  const days = EXPIRY_OPTIONS.find((o) => o.value === expiry)?.days;
  return days ? new Date(now + days * DAY_MS).toISOString() : undefined;
}

/** Scales a positive amount using 6 dp of integer math to avoid floating-point drift. */
function scaleToUnits(amount: number, decimals: number): bigint {
  const factor = BigInt(10) ** BigInt(decimals);
  return (BigInt(Math.round(amount * 1e6)) * factor) / BigInt(1e6);
}

export function toWei(amount: string, decimals: number): string {
  const parsed = parseFloat(amount) || 0;
  if (parsed <= 0) return "0";
  return scaleToUnits(parsed, decimals).toString();
}

/**
 * Convert the user's slippage preference into a `minBuyAmount` (raw uint256
 * string) sent to the backend. "Auto" or missing estimates fall back to "1"
 * (1 wei) — a non-zero floor that the contract / CoW solver treats as "any
 * non-zero fill counts". A numeric percent applies `(1 - pct/100)` to the
 * current estimated buy amount.
 */
export function computeMinBuyAmount(
  slippage: Slippage,
  amountOutEstimate: number,
  buyDecimals: number
): string {
  if (slippage === "auto" || !Number.isFinite(amountOutEstimate) || amountOutEstimate <= 0) {
    return "1";
  }
  const floor = amountOutEstimate * (1 - slippage / 100);
  if (!(floor > 0)) return "1";
  const scaled = scaleToUnits(floor, buyDecimals);
  // Guard against zero from extreme rounding on tiny estimates.
  return scaled > 0n ? scaled.toString() : "1";
}

type SafeSetupTransactions = Partial<
  Pick<SafeOrderTxs, "fallbackSetupTx" | "domainVerifierSetupTx">
>;
type SafeOrderTransactions = Pick<SafeOrderTxs, "tx" | "batchTx"> &
  SafeSetupTransactions & { sellAmount: string };

function safeSetupCalls({
  fallbackSetupTx,
  domainVerifierSetupTx,
}: SafeSetupTransactions): TxCall[] {
  return [fallbackSetupTx, domainVerifierSetupTx].flatMap((tx) => (tx ? [toTxCall(tx)] : []));
}

/** The Safe batch for a new order, given the vault relayer's current allowance. */
export function buildSafeCalls(order: SafeOrderTransactions, allowance: bigint): TxCall[] {
  // Already approved for at least the sell amount: skip the approve step.
  const baseCalls =
    allowance >= BigInt(order.sellAmount)
      ? [toTxCall(order.tx)]
      : order.batchTx.map((tx) => toTxCall(tx));

  return [...safeSetupCalls(order), ...baseCalls];
}

/** Refreshes Safe setup for an unsigned draft, including drafts saved before verifier setup. */
export async function resumeSafeCalls(
  client: Parameters<typeof buildSafeCowSetup>[0],
  safe: Address,
  savedCalls: TxCall[]
): Promise<TxCall[]> {
  const setup = await buildSafeCowSetup(client, safe);
  return [
    ...safeSetupCalls(setup),
    ...savedCalls.filter((call) => !safeCowSetupAction(call, safe)),
  ];
}

/**
 * A regular wallet's calls: approve the poller when needed, then one setup transaction that
 * creates the order on the wallet's CoW Shed (and deploys the shed on first use).
 */
export function buildCowShedCalls(
  order: Pick<CowShedOrderTxs, "approvalTx" | "setupTx" | "shedDeployed">,
  sellSymbol: string
): TxCall[] {
  const setupLabel = order.shedDeployed
    ? "Create the swap"
    : "Set up your CoW Shed and create the swap";
  return [
    ...(order.approvalTx ? [toTxCall(order.approvalTx, `Approve ${sellSymbol}`)] : []),
    toTxCall(order.setupTx, setupLabel),
  ];
}

/** Preserve the original setup calldata and rebuild only the optional token approval. */
export function resumeCowShedCalls(
  setup: TxCall,
  sellToken: Address,
  sellSymbol: string,
  sellAmount: bigint,
  allowance: bigint
): TxCall[] {
  if (allowance >= sellAmount) return [setup];
  return [
    {
      to: sellToken,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [COMPOSABLE_COW_POLLER, maxUint256],
      }),
      value: 0n,
      label: `Approve ${sellSymbol}`,
    },
    setup,
  ];
}
