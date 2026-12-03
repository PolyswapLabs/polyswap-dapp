import type { ReactNode } from "react";
import { Icon, PolymarketIcon } from "@/components/icons";
import { Button } from "@/components/primitives/Button";
import { BackLink, DefinitionRow, ErrorAlert } from "@/components/primitives/PageBlocks";
import { Shimmer } from "@/components/primitives/Shimmer";
import { TokenLogo } from "@/components/primitives/TokenLogo";
import type { OrderTxAction } from "@/client/pendingTx";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import type { DraftSigningState } from "@/hooks/useCancelSwap";
import { formatDate, formatDateTime, formatNumber, formatPercent } from "@/utils/format";
import { polymarketEventUrl } from "@/utils/links";
import type { MarketViewModel } from "@/types/viewModels";
import { Status } from "./Status";

interface SwapHeaderProps {
  order: OrderViewModel;
  marketQuestion: string | undefined;
  isTitlePending: boolean;
  cancellable: boolean;
  draftSigning: DraftSigningState | null;
  resuming: boolean;
  cancelPending: boolean;
  /** The order action whose transaction was sent but has no known outcome yet. */
  pendingTx: OrderTxAction | null;
  cancelError: string | null;
  cancelNotice: string | null;
  onCancel: () => void;
  onCheckStatus: () => void;
  onResumeSigning: () => void;
}

export function SwapHeader({
  order,
  marketQuestion,
  isTitlePending,
  cancellable,
  draftSigning,
  resuming,
  cancelPending,
  pendingTx,
  cancelError,
  cancelNotice,
  onCancel,
  onCheckStatus,
  onResumeSigning,
}: SwapHeaderProps) {
  const checkStatusLabel = pendingTx ? CHECK_STATUS_LABEL[pendingTx] : null;

  return (
    <div className="border-b border-ink pb-6 lg:pb-8">
      <div className="flex items-center justify-between gap-3">
        <BackLink href="/dashboard">Back to my swaps</BackLink>
        <Status
          kind={order.phase === "draft" ? "draft" : order.status}
          className="min-h-8 shrink-0 px-3 text-xs sm:min-h-9 sm:px-4 sm:text-[13px]"
        />
      </div>
      <div className="mt-4 sm:mt-5">
        {isTitlePending ? (
          <Shimmer className="h-16 max-w-3xl sm:h-20" />
        ) : (
          <h1 className="max-w-4xl font-serif text-2xl leading-tight text-pretty wrap-break-word min-[360px]:text-[28px] sm:text-3xl lg:text-[40px]">
            {marketQuestion ?? order.nickname}
          </h1>
        )}
      </div>
      <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          {marketQuestion && <p className="font-medium wrap-break-word">{order.nickname}</p>}
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-ink-3">
            <span className="num wrap-anywhere">
              {formatNumber(order.sellAmount, 2)} {order.sellSymbol}
            </span>
            <span>Expires {formatDate(order.endTime)}</span>
          </div>
        </div>
        {(cancellable || draftSigning || checkStatusLabel) && (
          <div className="flex min-w-0 flex-col gap-2 sm:max-w-72 sm:shrink-0">
            {(checkStatusLabel || cancellable) && (
              <Button
                className="max-w-full self-end text-left"
                disabled={!checkStatusLabel && cancelPending}
                onClick={checkStatusLabel ? onCheckStatus : onCancel}
              >
                {checkStatusLabel ? (
                  <span aria-hidden className="pulse-dot size-1.5 shrink-0 rounded-full bg-paper" />
                ) : (
                  <Icon.trash size={14} className="shrink-0" aria-hidden />
                )}
                {checkStatusLabel ?? (cancelPending ? "Cancelling…" : "Cancel swap")}
              </Button>
            )}
            {draftSigning === "ready" && (
              <Button
                className="max-w-full self-end text-left"
                disabled={resuming}
                onClick={onResumeSigning}
              >
                {resuming ? "Checking swap…" : "Continue signing"}
                <Icon.arrowRight size={14} className="shrink-0" aria-hidden />
              </Button>
            )}
            {draftSigning && (
              <p role="status" className="text-right text-sm text-ink-3">
                {DRAFT_SIGNING_COPY[draftSigning]}
              </p>
            )}
            {cancelNotice && (
              <p role="status" className="text-right text-sm text-ink-3">
                {cancelNotice}
              </p>
            )}
          </div>
        )}
      </div>
      <OrderErrorNotice order={order} />
      {cancelError && <ErrorAlert className="mt-4 px-4 py-3 text-sm">{cancelError}</ErrorAlert>}
    </div>
  );
}

const CHECK_STATUS_LABEL: Record<OrderTxAction, string> = {
  create: "Creation pending · Check status",
  cancel: "Cancellation pending · Check status",
};

const DRAFT_SIGNING_COPY: Record<DraftSigningState, string> = {
  ready: "Your swap goes live after the creation transaction confirms.",
  submitted: "You can cancel once the swap is live.",
  confirmed: "Confirmed on-chain. Waiting for the dashboard to update.",
  unavailable: "Signing details are unavailable in this browser.",
  expired: "This draft has expired. Start a new swap to continue.",
  paused: "Swap creation is temporarily paused.",
};

export function RetryNote({ retryAt }: { retryAt: number | null }) {
  if (retryAt === null || retryAt <= Math.floor(Date.now() / 1000)) return null;
  return <> · retry around {formatDateTime(retryAt * 1000)}</>;
}

/** A live CoW Shed order the wallet can no longer fund: the poller can't pull the sell amount. */
export function FundingShortfallNotice({ order }: { order: OrderViewModel }) {
  return (
    <ErrorAlert className="mt-4 px-4 py-3 text-sm">
      Your wallet&apos;s {order.sellSymbol} balance or approval no longer covers this swap. Top it
      up before the trigger fires, or the swap can&apos;t settle.
    </ErrorAlert>
  );
}

function OrderErrorNotice({ order }: { order: OrderViewModel }) {
  if (!order.lastErrorReason) return null;
  if (order.phase === "errored") {
    return <ErrorAlert className="mt-2">Errored: {order.lastErrorReason}</ErrorAlert>;
  }
  if (order.phase !== "live") return null;
  return (
    <p className="mt-2 text-xs text-ink-3">
      Waiting: {order.lastErrorReason}
      <RetryNote retryAt={order.lastErrorRetryAt} />
    </p>
  );
}

export function DealCard({ order }: { order: OrderViewModel }) {
  const isFilled = order.phase === "filled";

  return (
    <section aria-label="The deal" className="border border-ink bg-paper-2 p-5">
      <div className="grid grid-cols-[28px_1fr] items-center gap-x-3 gap-y-2">
        <TokenLogo symbol={order.sellSymbol} logoURI={order.sellLogoURI} size={28} />
        <span className="num text-lg">
          {isFilled
            ? formatNumber(order.actualSellAmount ?? order.sellAmount, 2)
            : formatNumber(order.sellAmount, 2)}{" "}
          {order.sellSymbol}
        </span>
        <span className="flex justify-center" aria-hidden>
          <Icon.arrowDown size={14} className="text-ink-3" />
        </span>
        <span aria-hidden />
        <TokenLogo symbol={order.buySymbol} logoURI={order.buyLogoURI} size={28} />
        <span className="num text-lg">
          {isFilled && order.actualBuyAmount !== null
            ? `${formatNumber(order.actualBuyAmount, 6)} ${order.buySymbol}`
            : order.buySymbol}
        </span>
      </div>
      {isFilled && order.actualBuyAmount !== null && order.actualSellAmount !== null && (
        <p className="mt-3 text-xs text-ink-3">
          Filled at{" "}
          <span className="num text-ink-2">
            1 {order.sellSymbol} = {formatNumber(order.actualBuyAmount / order.actualSellAmount, 6)}{" "}
            {order.buySymbol}
          </span>
        </p>
      )}
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-rule-soft pt-3 text-xs">
        <DefinitionRow term="Trigger" value={`${order.side} ≃ ${formatPercent(order.threshold)}`} />
        <DefinitionRow term="Created" value={formatDate(order.startTime)} />
        <DefinitionRow term="Expires" value={formatDate(order.endTime)} />
      </dl>
    </section>
  );
}

export function MarketLinkCard({ market }: { market: MarketViewModel }) {
  return (
    <section aria-label="Market" className="border border-ink bg-paper p-5">
      <ExternalLink href={polymarketEventUrl(market)}>
        <PolymarketIcon size={16} className="text-ink" />
        View on Polymarket
      </ExternalLink>
    </section>
  );
}

function cowOrderCaption(order: OrderViewModel): string {
  if (order.phase === "filled") {
    return "Includes the actual fill price and the on-chain settlement.";
  }
  return order.triggerMatchedAt || order.gateOpenedAt
    ? "Trigger fired — waiting on the swap to settle."
    : "Will appear here once the trigger fires and the swap settles.";
}

export function CowOrderCard({ order }: { order: OrderViewModel }) {
  return (
    <section aria-label="CoW order" className="border border-ink bg-paper p-5">
      <CowExplorerLink order={order} />
      <p className="mt-2 text-xs text-ink-3">{cowOrderCaption(order)}</p>
    </section>
  );
}

function CowExplorerLink({ order }: { order: OrderViewModel }) {
  if (order.phase === "filled" && order.orderUid) {
    return (
      <ExternalLink href={`https://explorer.cow.fi/pol/orders/${order.orderUid}`}>
        View on CoW Explorer
      </ExternalLink>
    );
  }
  // CoW indexes orders under their on-chain owner: the Safe, or the EOA's CoW Shed.
  return (
    <ExternalLink href={`https://explorer.cow.fi/pol/address/${order.owner}`}>
      {order.ownerType === "cowshed"
        ? "See your CoW Shed's orders on CoW Explorer"
        : "See this wallet's orders on CoW Explorer"}
    </ExternalLink>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="group inline-flex items-center gap-2 text-sm hover:underline"
    >
      {children}
      <Icon.arrowUpRight
        size={12}
        className="text-ink-3 transition-colors group-hover:text-ink"
        aria-hidden
      />
    </a>
  );
}
