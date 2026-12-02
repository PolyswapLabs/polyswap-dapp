import type { ReactNode } from "react";
import { Dial } from "@/components/charts/Dial";
import { Tape } from "@/components/charts/Tape";
import { OddsAxis } from "@/components/primitives/PageBlocks";
import { Shimmer } from "@/components/primitives/Shimmer";
import type { OrderOddsSeries } from "@/hooks/useOrderOddsSeries";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import { formatPercent } from "@/utils/format";
import { describeTriggerDistance } from "@/client/orders/orderMetrics";
import { DAY_MS } from "@/utils/time";

interface Props {
  order: OrderViewModel;
  series: OrderOddsSeries;
}

export function OddsTracker({ order, series }: Props) {
  return (
    <section aria-label="Tracker" className="@container border border-ink bg-paper p-4 sm:p-6">
      {series.isPending ? (
        <OddsTrackerSkeleton threshold={order.threshold} />
      ) : (
        <TrackerContent order={order} series={series} />
      )}
    </section>
  );
}

function TrackerHeader({
  threshold,
  dial,
  currentOddsLabel,
  status,
}: {
  threshold: number;
  dial: ReactNode;
  currentOddsLabel?: string;
  status: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5 @min-[28rem]:grid-cols-[auto_minmax(0,1fr)_auto]">
      <div className="row-span-2 flex @min-[28rem]:row-span-1" aria-hidden>
        {dial}
      </div>
      <div className="self-end @min-[28rem]:self-center">
        <p className="text-sm font-medium">
          Current odds{currentOddsLabel && <span className="sr-only">, {currentOddsLabel}</span>}
        </p>
        <p className="text-sm text-ink-3">Trigger at {formatPercent(threshold)}</p>
      </div>
      <div className="col-start-2 self-start justify-self-start @min-[28rem]:col-start-auto @min-[28rem]:self-center @min-[28rem]:justify-self-end">
        {status}
      </div>
    </div>
  );
}

function TrackerContent({ order, series }: Props) {
  const { odds, timestamps, currentOdds } = series;
  const currentOddsLabel = formatPercent(currentOdds);
  const executedAtSec = order.filledAt ? order.filledAt.getTime() / 1000 : undefined;
  const daysWaiting = Math.max(0, Math.floor((Date.now() - order.startTime.getTime()) / DAY_MS));

  return (
    <>
      <TrackerHeader
        threshold={order.threshold}
        dial={
          <Dial
            current={currentOdds}
            threshold={order.threshold}
            side={order.side}
            triggerOn="drop"
            size={88}
            valueLabel={currentOddsLabel}
            animate
          />
        }
        currentOddsLabel={currentOddsLabel}
        status={
          <p className="num border border-ink bg-paper-2 px-3 py-1.5 text-xs @min-[28rem]:py-2 @min-[28rem]:text-sm">
            {describeTriggerDistance(order, currentOdds)}
          </p>
        }
      />

      {/* Vertical padding on top is generous so the execution-marker
          icon (which floats above the chart top) isn't clipped by the
          outer card. We deliberately don't use overflow-hidden here. */}
      <div className="mt-5 flex gap-3 border border-rule-soft bg-paper-2 px-3 pt-7 pb-3">
        <OddsAxis />
        <div className="min-w-0 flex-1">
          <Tape
            data={odds}
            timestamps={timestamps}
            executedAt={executedAtSec}
            threshold={order.threshold}
            side={order.side}
            width={760}
            height={200}
            className="w-full"
            animate
            interactive
          />
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 border border-ink">
        <Stat label="High" value={formatPercent(Math.max(...odds))} />
        <Stat label="Low" value={formatPercent(Math.min(...odds))} />
        <Stat label="Time waiting" value={`${daysWaiting}d`} />
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-r border-ink p-3 text-center last:border-r-0 sm:p-4">
      <p className="text-xs text-ink-3 sm:text-sm">{label}</p>
      <p className="num mt-1 text-base font-semibold sm:text-lg">{value}</p>
    </div>
  );
}

/**
 * Sized to the real tracker so the swap-in causes no layout shift. The trigger
 * threshold caption is preserved (it's known from the order itself); the
 * data-dependent bits — current odds, distance label, chart, high/low —
 * shimmer until the per-market queries resolve.
 */
function OddsTrackerSkeleton({ threshold }: { threshold: number }) {
  return (
    <>
      <TrackerHeader
        threshold={threshold}
        dial={<Shimmer className="size-[88px] rounded-full" />}
        status={<Shimmer className="h-[30px] w-32 @min-[28rem]:h-[38px]" />}
      />

      <div className="mt-5 flex gap-3 border border-rule-soft bg-paper-2 px-3 pt-7 pb-3">
        <OddsAxis />
        <div className="min-w-0 flex-1">
          <Shimmer className="h-[200px] w-full" />
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 border border-ink">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="border-r border-ink p-3 text-center last:border-r-0 sm:p-4">
            <Shimmer className="mx-auto h-3 w-12" />
            <Shimmer className="mx-auto mt-2 h-5 w-10" />
          </div>
        ))}
      </div>
    </>
  );
}
