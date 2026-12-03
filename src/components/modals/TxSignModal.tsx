"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Address, Hash } from "viem";
import { useAccount, useSwitchChain, type Connector } from "wagmi";
import { polygon } from "wagmi/chains";
import { Button } from "@/components/primitives/Button";
import { Modal } from "@/components/primitives/Modal";
import { Icon } from "@/components/icons";
import { useEoaTxFlow } from "@/hooks/eoa/useEoaTxFlow";
import { useSafeSignFlow } from "@/hooks/safe/useSafeSignFlow";
import { useTxSignModalFlow } from "@/hooks/useTxSignModalFlow";
import { polygonscanTxUrl } from "@/utils/links";
import { isUserRejection } from "@/utils/errors";
import { safeCowSetupAction } from "@/shared/safeCowSetup";
import type { PendingTxTarget } from "@/client/pendingTx";
import type { TxCall, TxFlow, TxFlowPhase, TxStep } from "@/client/tx";

export type WalletKind = "safe" | "eoa";

export type TxSignModalProps = {
  open: boolean;
  onClose: () => void;
  /**
   * `safe`: the calls are bundled into one Safe transaction (multisig-aware
   * tracking). `eoa`: they are sent from the connected wallet, batched when it
   * supports EIP-5792, otherwise one by one.
   */
  wallet: WalletKind;
  /**
   * The order action being signed. While a transaction sent for it has no known outcome, the
   * modal checks on that transaction instead of sending the action again.
   */
  target: PendingTxTarget;
  /** The wallet the calls were prepared for: nothing is sent from another account. */
  account: Address;
  /**
   * The calls to send. Empty to only check on the action's pending transaction.
   *
   * Should remain stable (same intended batch) across retries — if the parent
   * rebuilds this array on every render, memoize it with useMemo. The "Try
   * again" affordance on terminal error states re-sends this same batch.
   */
  calls: TxCall[];
  /** Called once the transaction is confirmed on-chain. */
  onConfirmed: (onChainHash: Hash) => void;
  /** Optional human-readable summary shown on the review screen. */
  summary?: React.ReactNode;
};

/** Failure screens that offer a retry. Phases without a body show the flow's own message. */
const TERMINAL_COPY = {
  reverted: {
    heading: "Transaction reverted",
    body: "The transaction executed on chain but reverted. No funds moved.",
  },
  rejected: { heading: "Cancelled" },
  error: { heading: "Something went wrong" },
} as const satisfies Record<string, { heading: string; body?: string }>;

const WALLET_COPY = {
  safe: {
    review:
      "This will send a single Safe transaction. You’ll be asked to confirm it in your connected signer.",
    walletHeading: "Open your Safe wallet",
    walletBody: "Confirm the transaction in Safe{Wallet} or your connected signer.",
    checkingBody: "Looking up the Safe transaction you already proposed.",
  },
  eoa: {
    review: "You’ll be asked to confirm in your wallet.",
    walletHeading: "Confirm in your wallet",
    walletBody: "Confirm the transaction in your wallet.",
    checkingBody: "Looking up the transaction you already sent.",
  },
} as const satisfies Record<WalletKind, Record<string, string>>;

/** " (2/3)" while a wallet that can't batch steps through several transactions. */
function stepSuffix(step: TxStep | undefined): string {
  return step ? ` (${step.index}/${step.total})` : "";
}

export function TxSignModal(props: TxSignModalProps) {
  return props.wallet === "eoa" ? <EoaTxSignModal {...props} /> : <SafeTxSignModal {...props} />;
}

function SafeTxSignModal(props: TxSignModalProps) {
  return <TxSignModalView {...props} flow={useSafeSignFlow(props.target, props.account)} />;
}

function EoaTxSignModal(props: TxSignModalProps) {
  return <TxSignModalView {...props} flow={useEoaTxFlow(props.target, props.account)} />;
}

function TxSignModalView({
  open,
  onClose,
  wallet,
  target,
  account,
  calls,
  onConfirmed,
  summary,
  flow,
}: TxSignModalProps & { flow: TxFlow }) {
  const creationLock =
    target.action === "create"
      ? `polyswap.create.${account.toLowerCase()}.${target.orderId}`
      : undefined;
  const { state, startTransaction, hasPending, forget } = useTxSignModalFlow(
    flow,
    calls,
    open,
    creationLock
  );
  const { chainId, connector } = useAccount();
  const copy = WALLET_COPY[wallet];
  const setsCowVerifier =
    wallet === "safe" &&
    calls.some((call) => safeCowSetupAction(call, account) === "domainVerifier");
  const verifierNotice =
    "This transaction sets ComposableCoW as your Safe’s Polygon CoW domain verifier, replacing any existing verifier for that domain.";

  // Hold the latest onConfirmed in a ref so we can fire it exactly once on
  // success without putting it in the deps (which would re-run the effect on
  // every render even when nothing meaningful changed).
  const onConfirmedRef = useRef(onConfirmed);
  useLayoutEffect(() => {
    onConfirmedRef.current = onConfirmed;
  });

  useEffect(() => {
    if (state.phase === "success") {
      onConfirmedRef.current(state.onChainHash);
    }
  }, [state]);

  const sendTransaction = () => void startTransaction();
  const canRetry = calls.length > 0 || target.action !== "create";

  const renderStep = () => {
    const canSign =
      !hasPending &&
      ((canRetry && state.phase === "wrongNetwork") ||
        (calls.length > 0 &&
          (state.phase === "idle" ||
            state.phase === "awaitingNextSignature" ||
            state.phase in TERMINAL_COPY)));
    if (canSign && chainId !== undefined && chainId !== polygon.id) {
      return <SwitchNetworkScreen connector={connector} onClose={onClose} />;
    }

    switch (state.phase) {
      case "idle":
        // A pending transaction is checked on as soon as the modal opens.
        if (hasPending) {
          return <PendingScreen heading="Checking your transaction…" body={copy.checkingBody} />;
        }
        if (target.action === "create" && calls.length === 0) {
          return (
            <ErrorScreen
              heading="No transaction to check"
              body="Return to the swap to see its current status."
              onClose={onClose}
            />
          );
        }
        return (
          <ReviewScreen
            summary={summary}
            body={setsCowVerifier ? verifierNotice : copy.review}
            onClose={onClose}
            onContinue={sendTransaction}
          />
        );
      case "wrongNetwork":
        return (
          <ReviewScreen
            summary={summary}
            body={
              setsCowVerifier
                ? `Your wallet changed networks. Make sure it’s on Polygon before signing. ${verifierNotice}`
                : "Your wallet changed networks. Make sure it’s on Polygon before signing."
            }
            onClose={onClose}
            onContinue={sendTransaction}
          />
        );
      case "wallet":
        return (
          <PendingScreen
            heading={`${copy.walletHeading}${stepSuffix(state.step)}`}
            body={state.step?.label ?? copy.walletBody}
          />
        );
      case "proposed":
        return <PendingScreen heading="Submitting…" body="Safe is preparing the transaction." />;
      case "awaitingSignatures":
        return (
          <PendingScreen
            heading={`Awaiting signatures (${state.have}/${state.need})`}
            body="Other Safe owners need to sign before this can execute."
          />
        );
      case "awaitingExecution":
        return (
          <PendingScreen
            heading={`Confirming on chain…${stepSuffix(state.step)}`}
            body={
              state.step?.label ??
              "Your signature is in. Waiting for the network to include the transaction."
            }
          />
        );
      case "awaitingNextSignature":
        return (
          <div className="space-y-4">
            <div role="status" className="space-y-1">
              <p className="font-serif text-2xl">Approval confirmed</p>
              <p className="text-sm text-ink-2">
                {canRetry
                  ? "Continue in your wallet to create the swap."
                  : "Return to the swap to continue signing."}
              </p>
            </div>
            <ScreenActions
              onClose={onClose}
              onContinue={canRetry ? sendTransaction : undefined}
              continueLabel={state.step?.label ?? "Continue signing"}
              closeLabel="Close"
            />
          </div>
        );
      case "success":
        return <SuccessScreen onChainHash={state.onChainHash} onClose={onClose} />;
      case "reverted":
        return (
          <ErrorScreen
            {...TERMINAL_COPY.reverted}
            detail={`On-chain hash: ${state.onChainHash}`}
            onClose={onClose}
            onRetry={canRetry ? sendTransaction : undefined}
          />
        );
      case "stalled":
        return (
          <StalledScreen
            {...stalledCopy(wallet, state)}
            onClose={onClose}
            onCheckAgain={sendTransaction}
            onForget={target.action === "create" ? undefined : forget}
          />
        );
      case "rejected":
      case "error":
        return (
          <ErrorScreen
            heading={TERMINAL_COPY[state.phase].heading}
            body={state.message}
            onClose={onClose}
            onRetry={canRetry ? sendTransaction : undefined}
          />
        );
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Confirm transaction"
      size="md"
      hideClose
      staticDismiss
    >
      <div className="p-5 sm:p-6">{renderStep()}</div>
    </Modal>
  );
}

/** Copy for a transaction not confirmed within the tracking window. */
export function stalledCopy(
  wallet: WalletKind,
  state: Extract<TxFlowPhase, { phase: "stalled" }>
): { heading: string; body: string } {
  if (wallet === "safe") {
    if (state.signatures) {
      const { have, need } = state.signatures;
      return {
        heading: `Waiting for the other owners (${have}/${need})`,
        body: "This Safe transaction needs more signatures in Safe{Wallet}. It stays saved here: check again once the other owners have signed.",
      };
    }
    return {
      heading: "Waiting for the Safe transaction",
      body: "It hasn't executed yet. Execute it in Safe{Wallet} if it has all its signatures, then check again.",
    };
  }
  return {
    heading: `Still not confirmed${stepSuffix(state.step)}`,
    body: "Your transaction hasn't been confirmed after 3 minutes, but it can still go through. If your wallet shows it as pending, speed it up or cancel it there, then check again.",
  };
}

function ScreenActions({
  onClose,
  onContinue,
  continueLabel,
  continueDisabled,
  closeLabel = "Cancel",
}: {
  onClose: () => void;
  onContinue?: () => void;
  continueLabel: string;
  continueDisabled?: boolean;
  closeLabel?: string;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
      <Button variant="ghost" size="md" onClick={onClose}>
        {closeLabel}
      </Button>
      {onContinue && (
        <Button variant="accent" size="md" onClick={onContinue} disabled={continueDisabled}>
          {continueLabel}
          <Icon.arrowRight size={14} aria-hidden />
        </Button>
      )}
    </div>
  );
}

function SwitchNetworkScreen({
  connector,
  onClose,
}: {
  connector: Connector | undefined;
  onClose: () => void;
}) {
  const { switchChain, isPending, error } = useSwitchChain();
  const manualSwitch =
    connector?.id === "safe"
      ? "Open PolySwap from a Safe on Polygon."
      : "Select Polygon in your wallet to continue.";
  let body = connector?.switchChain ? "Switch your wallet to Polygon to sign." : manualSwitch;
  if (isPending) body = "Confirm the network switch in your wallet.";
  if (error) {
    body = isUserRejection(error)
      ? "You declined the switch. Try again or select Polygon in your wallet."
      : `The wallet couldn’t switch networks. ${manualSwitch}`;
  }
  return (
    <div className="space-y-5">
      <div role="status" className="space-y-1">
        <p className="font-serif text-2xl">Polygon required</p>
        <p className="text-sm text-ink-2">{body}</p>
      </div>
      <ScreenActions
        onClose={onClose}
        onContinue={
          connector?.switchChain ? () => switchChain({ chainId: polygon.id, connector }) : undefined
        }
        continueLabel={isPending ? "Switching…" : "Switch to Polygon"}
        continueDisabled={isPending}
      />
    </div>
  );
}

function ReviewScreen({
  summary,
  body,
  onClose,
  onContinue,
}: {
  summary: ReactNode;
  body: string;
  onClose: () => void;
  onContinue: () => void;
}) {
  return (
    <div className="space-y-5">
      {summary && (
        <div className="border-b border-ink pb-4 font-serif text-lg leading-snug italic">
          {summary}
        </div>
      )}
      <p className="text-sm text-ink-2">{body}</p>
      <ScreenActions onClose={onClose} onContinue={onContinue} continueLabel="Approve & sign" />
    </div>
  );
}

function SuccessScreen({ onChainHash, onClose }: { onChainHash: Hash; onClose: () => void }) {
  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4">
        <DrawnCheck />
        <div role="status" aria-live="polite" className="space-y-1">
          <p className="font-serif text-2xl leading-tight">Done.</p>
          <p className="text-sm text-ink-2">
            Your transaction is on chain.{" "}
            {/* TODO: derive block-explorer URL from chain config when multi-network support lands */}
            <a
              href={polygonscanTxUrl(onChainHash)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 whitespace-nowrap text-ink underline underline-offset-2 hover:text-ink-2"
            >
              View on Polygonscan
              <Icon.arrowUpRight size={12} aria-hidden />
            </a>
          </p>
        </div>
      </div>
      <Button variant="ink" size="lg" className="w-full" onClick={onClose}>
        Close
      </Button>
    </div>
  );
}

function PendingScreen({ heading, body }: { heading: string; body: string }) {
  return (
    <div className="flex flex-col items-start gap-4 py-4">
      <span
        aria-hidden
        className="inline-flex size-12 items-center justify-center border border-ink bg-paper-2"
      >
        <span className="size-2 animate-pulse bg-accent" />
      </span>
      <div role="status" aria-live="polite">
        <p className="font-serif text-2xl">{heading}</p>
        <p className="text-sm text-ink-2">{body}</p>
      </div>
    </div>
  );
}

function ErrorScreen({
  heading,
  body,
  detail,
  onClose,
  onRetry,
}: {
  heading: string;
  body: string;
  detail?: string;
  onClose: () => void;
  onRetry?: () => void;
}) {
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="inline-flex size-10 items-center justify-center border border-no bg-no/10"
        >
          <Icon.x size={18} className="text-no" aria-hidden />
        </span>
        <p className="font-serif text-2xl">{heading}</p>
      </div>
      <p className="text-sm text-ink-2">{body}</p>
      {detail && (
        <p className="border border-rule-soft bg-paper-2 px-3 py-2 font-mono text-xs break-all text-ink-3">
          {detail}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" size="md" onClick={onClose}>
          Close
        </Button>
        {onRetry && (
          <Button variant="accent" size="md" onClick={onRetry}>
            Try again
            <Icon.arrowRight size={14} aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );
}

function StalledScreen({
  heading,
  body,
  onClose,
  onCheckAgain,
  onForget,
}: {
  heading: string;
  body: string;
  onClose: () => void;
  onCheckAgain: () => void;
  onForget?: () => void;
}) {
  const [confirmingForget, setConfirmingForget] = useState(false);
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="inline-flex size-10 items-center justify-center border border-ink bg-paper-2"
        >
          <span className="size-2 bg-accent" />
        </span>
        <p className="font-serif text-2xl">{heading}</p>
      </div>
      <p className="text-sm text-ink-2">{body}</p>
      {confirmingForget && onForget ? (
        <div className="space-y-3 border border-no bg-no/10 px-3 py-3">
          <p className="text-sm">
            Only stop tracking it if your wallet shows it as failed or cancelled. If it still goes
            through, sending again could run it twice.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" size="md" onClick={() => setConfirmingForget(false)}>
              Keep tracking
            </Button>
            <Button variant="ink" size="md" onClick={onForget}>
              Stop tracking
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          {onForget && (
            <button
              type="button"
              className="text-left text-xs text-ink-3 underline underline-offset-2 hover:text-ink-2 sm:mr-auto"
              onClick={() => setConfirmingForget(true)}
            >
              It failed in my wallet
            </button>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="ghost" size="md" onClick={onClose}>
              Close
            </Button>
            <Button variant="accent" size="md" onClick={onCheckAgain}>
              Check again
              <Icon.arrowRight size={14} aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Hand-drawn check that strokes itself in over 480ms once on mount.
 * Pure SVG SMIL — no client-only motion bundle, server-renderable.
 */
function DrawnCheck() {
  return (
    <span
      aria-hidden
      className="inline-flex size-10 items-center justify-center border border-ink bg-yes"
    >
      <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
        <path
          d="M5 11.5 L9.5 16 L17.5 7"
          stroke="var(--color-paper)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1}
        >
          <animate
            attributeName="stroke-dashoffset"
            from="1"
            to="0"
            dur="0.48s"
            begin="0.08s"
            fill="freeze"
            calcMode="spline"
            keySplines="0.16 1 0.3 1"
            keyTimes="0;1"
          />
        </path>
      </svg>
    </span>
  );
}
