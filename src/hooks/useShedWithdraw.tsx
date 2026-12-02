"use client";

import { useState } from "react";
import { formatUnits, type Address } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { pendingTxTargetKey } from "@/client/pendingTx";
import type { TxCall } from "@/client/tx";
import type { useCowShedFunds, ShedTokenFunds } from "@/hooks/useCowShedFunds";
import { usePendingTxKeys } from "@/hooks/usePendingTx";
import { shedTransaction, shedTransferCall } from "@/shared/cowShed";
import { getErrorMessage } from "@/utils/errors";
import { formatNumber } from "@/utils/format";

export interface ShedFundsRow extends ShedTokenFunds {
  /** Formatted withdrawable amount with its symbol. */
  label: string;
  /** A withdrawal of this token was sent and has no known outcome yet. */
  txPending: boolean;
  /** A cancellation refunding this token is pending: withdrawing now could pay twice. */
  locked: boolean;
}

/** Withdrawing a token's free funds from the connected EOA's CoW Shed back to the EOA. */
export function useShedWithdraw(shedFunds: ReturnType<typeof useCowShedFunds>) {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const [signing, setSigning] = useState<{
    token: Address;
    label: string;
    calls: TxCall[];
    account: Address;
  } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const withdrawing = usePendingTxKeys(
    address,
    shedFunds.funds.map(({ token }) => ({ action: "withdraw" as const, token }))
  );
  const cancelling = usePendingTxKeys(
    address,
    shedFunds.shedOrders.map((o) => ({ action: "cancel" as const, orderId: o.numericId }))
  );
  const lockedTokens = new Set(
    shedFunds.shedOrders
      .filter((o) => cancelling.has(pendingTxTargetKey({ action: "cancel", orderId: o.numericId })))
      .map((o) => o.sellToken.toLowerCase())
  );

  const rows: ShedFundsRow[] = shedFunds.funds
    .map((f) => ({
      ...f,
      label: `${formatNumber(Number(formatUnits(f.withdrawable, f.decimals)), 2)} ${f.symbol}`,
      txPending: withdrawing.has(pendingTxTargetKey({ action: "withdraw", token: f.token })),
      locked: lockedTokens.has(f.token.toLowerCase()),
    }))
    .filter((row) => row.withdrawable > 0n || row.txPending);

  const withdraw = async (row: ShedFundsRow) => {
    if (!address || !publicClient || preparing || row.locked) return;
    setError(null);
    setPreparing(true);
    try {
      // Read fresh: the poller may have pulled more, or an order may have settled meanwhile.
      const amount = await shedFunds.freshWithdrawable(row.token);
      if (amount === 0n) {
        setError("There is nothing left to withdraw for this token.");
        return;
      }
      const shed = shedFunds.shed as Address;
      const code = await publicClient.getCode({ address: shed });
      const tx = shedTransaction(address, Boolean(code && code !== "0x"), [
        shedTransferCall({ token: row.token, to: address, amount }),
      ]);
      setSigning({
        token: row.token,
        label: `${formatNumber(Number(formatUnits(amount, row.decimals)), 2)} ${row.symbol}`,
        calls: [{ ...tx, value: 0n }],
        account: address,
      });
    } catch (err) {
      setError(
        `Couldn't prepare the withdrawal. ${getErrorMessage(err, "Try again in a moment.")}`
      );
    } finally {
      setPreparing(false);
    }
  };

  /** Reopens the signing modal on a pending withdrawal, to check on it. */
  const checkStatus = (row: ShedFundsRow) => {
    if (!address) return;
    setError(null);
    setSigning({ token: row.token, label: row.symbol, calls: [], account: address });
  };

  const close = () => setSigning(null);

  const modalProps = signing && {
    open: true,
    onClose: close,
    wallet: "eoa" as const,
    target: { action: "withdraw" as const, token: signing.token },
    account: signing.account,
    calls: signing.calls,
    onConfirmed: () => {
      close();
      void shedFunds.refetch();
    },
    summary: <>Withdraw {signing.label} from your CoW Shed to your wallet</>,
  };

  return { rows, withdraw, checkStatus, preparing, error, modalProps };
}
