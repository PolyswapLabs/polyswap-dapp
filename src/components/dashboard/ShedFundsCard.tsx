"use client";

import { Button } from "@/components/primitives/Button";
import { ErrorAlert } from "@/components/primitives/PageBlocks";
import { TxSignModal } from "@/components/modals/TxSignModal";
import type { useCowShedFunds } from "@/hooks/useCowShedFunds";
import { useShedWithdraw, type ShedFundsRow } from "@/hooks/useShedWithdraw";

/** Sell tokens the connected EOA's CoW Shed holds beyond what its live swaps need. */
export function ShedFundsPanel({ shedFunds }: { shedFunds: ReturnType<typeof useCowShedFunds> }) {
  const { rows, withdraw, checkStatus, preparing, error, modalProps } = useShedWithdraw(shedFunds);
  if (rows.length === 0 && !modalProps) return null;
  return (
    <>
      <ShedFundsCard
        rows={rows}
        preparing={preparing}
        error={error}
        onWithdraw={(row) => void withdraw(row)}
        onCheckStatus={checkStatus}
      />
      {modalProps && <TxSignModal {...modalProps} />}
    </>
  );
}

export function ShedFundsCard({
  rows,
  preparing,
  error,
  onWithdraw,
  onCheckStatus,
}: {
  rows: ShedFundsRow[];
  preparing: boolean;
  error: string | null;
  onWithdraw: (row: ShedFundsRow) => void;
  onCheckStatus: (row: ShedFundsRow) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="Funds in your CoW Shed" className="border border-ink bg-paper p-5">
      <p className="eyebrow mb-3">Funds in your CoW Shed</p>
      <p className="text-sm text-ink-2">
        These were moved to your CoW Shed for swaps that were cancelled, expired or never settled.
        They don&apos;t belong to any live swap.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.token} className="flex flex-col gap-1">
            {row.txPending ? (
              <Button variant="ink" size="md" onClick={() => onCheckStatus(row)}>
                Withdrawal pending · Check status
              </Button>
            ) : (
              <Button
                variant="ink"
                size="md"
                disabled={preparing || row.locked}
                onClick={() => onWithdraw(row)}
              >
                Withdraw {row.label}
              </Button>
            )}
            {row.locked && !row.txPending && (
              <p className="text-xs text-ink-3">
                A cancellation returning {row.symbol} is still pending. Check it first.
              </p>
            )}
          </li>
        ))}
      </ul>
      {error && <ErrorAlert className="mt-3 px-3 py-2 text-sm">{error}</ErrorAlert>}
    </section>
  );
}
