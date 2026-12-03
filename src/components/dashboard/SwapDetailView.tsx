"use client";

import Link from "next/link";
import { useAccount } from "wagmi";
import { DetailSkeleton } from "@/components/primitives/DetailSkeleton";
import { PageMessage } from "@/components/primitives/PageBlocks";
import { TxSignModal } from "@/components/modals/TxSignModal";
import { useCancelSwap } from "@/hooks/useCancelSwap";
import { useDashboardFunds } from "@/hooks/useDashboardFunds";
import { useOrder } from "@/hooks/useOrders";
import { useOrderOddsSeries } from "@/hooks/useOrderOddsSeries";
import { OddsTracker } from "./OddsTracker";
import { ShedFundsPanel } from "./ShedFundsCard";
import { CowOrderCard, DealCard, MarketLinkCard, SwapHeader } from "./SwapDetailSections";
import { Timeline } from "./Timeline";

interface Props {
  orderId: string;
}

export function SwapDetailView({ orderId }: Props) {
  const { order, orders, isLoading, isError, errorMessage, walletConnected } = useOrder(orderId);
  const series = useOrderOddsSeries(order);
  const { address } = useAccount();
  const { fundingIssues, shedFunds } = useDashboardFunds(isLoading ? undefined : address, orders);
  const {
    cancel,
    pending,
    pendingTx,
    checkStatus,
    draftSigning,
    resumeSigning,
    resuming,
    error,
    notice,
    modalProps,
  } = useCancelSwap(order, shedFunds, series.market?.question);

  if (!walletConnected) {
    return <PageMessage>Connect your wallet to view this swap.</PageMessage>;
  }

  if (isLoading) {
    return <DetailSkeleton />;
  }

  if (isError || !order) {
    return (
      <PageMessage>
        {isError
          ? `We couldn't load that swap. ${errorMessage ?? ""}`
          : "We couldn't find that swap."}{" "}
        <Link href="/dashboard" className="underline">
          Back to my swaps
        </Link>
        .
      </PageMessage>
    );
  }

  const { market } = series;

  return (
    <div className="space-y-8 py-8 lg:py-10">
      <SwapHeader
        order={order}
        marketQuestion={market?.question}
        isTitlePending={series.isMarketPending}
        cancellable={order.phase === "live"}
        draftSigning={draftSigning}
        resuming={resuming}
        cancelPending={pending}
        pendingTx={pendingTx}
        cancelError={error}
        cancelNotice={notice}
        fundingIssue={fundingIssues?.get(order.id)}
        onCancel={() => void cancel()}
        onCheckStatus={checkStatus}
        onResumeSigning={() => void resumeSigning()}
      />

      <div className="grid gap-8 lg:grid-cols-12 lg:gap-10">
        <div className="space-y-8 lg:col-span-8">
          <OddsTracker order={order} series={series} />

          <section aria-labelledby="timeline-heading">
            <h2 id="timeline-heading" className="mb-4 font-serif text-xl sm:text-2xl">
              What&rsquo;s happened
            </h2>
            <div className="border border-ink bg-paper p-5 lg:p-6">
              <Timeline order={order} />
            </div>
          </section>
        </div>

        <aside className="lg:col-span-4">
          <div className="lg:sticky lg:top-6 lg:space-y-5">
            <DealCard order={order} />
            {order.ownerType === "cowshed" && <ShedFundsPanel shedFunds={shedFunds} />}
            {market && <MarketLinkCard market={market} />}
            <CowOrderCard order={order} />
          </div>
        </aside>
      </div>

      {modalProps && <TxSignModal {...modalProps} />}
    </div>
  );
}
