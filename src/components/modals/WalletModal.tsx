"use client";

import { useEffect, useMemo } from "react";
import { useConnect, type Connector } from "wagmi";
import { Button } from "@/components/primitives/Button";
import { Modal } from "@/components/primitives/Modal";
import { ErrorAlert } from "@/components/primitives/PageBlocks";
import { Icon } from "@/components/icons";
import { cn } from "@/utils/cn";
import { useWalletConnection } from "@/hooks/useWalletConnection";
import { capturePostHogEvent } from "@/client/analytics";
import { useRuntimeConfig } from "@/components/providers/RuntimeConfigProvider";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Called once a wallet is connected. */
  onConnected?: () => void;
}

interface ConnectorView {
  connector: Connector;
  label: string;
  blurb: string;
}

const META: Record<string, { label: string; blurb: string }> = {
  walletConnect: {
    label: "WalletConnect",
    blurb: "Scan a QR with a mobile wallet or your Safe wallet.",
  },
  injected: {
    label: "Browser wallet",
    blurb: "Connect the wallet installed in this browser.",
  },
};

function describe(c: Connector): { label: string; blurb: string } {
  return META[c.id] ?? { label: c.name, blurb: "Connect with this wallet." };
}

/**
 * Safe auto-connects when the dApp loads inside a Safe iframe (via the safe() connector's
 * unstable_getInfoTimeout), so it is never a clickable option. Browser wallets are listed only
 * when EOA orders are enabled: EIP-6963 wallets announce themselves with their rdns as id, and the
 * generic `injected` connector only matters when none did.
 */
export function visibleConnectors(connectors: readonly Connector[], eoaOrdersEnabled: boolean) {
  const hasAnnouncedWallets = connectors.some((c) => c.type === "injected" && c.id !== "injected");
  return connectors.filter((c) => {
    if (c.id === "safe") return false;
    if (c.type !== "injected") return true;
    return eoaOrdersEnabled && (c.id !== "injected" || !hasAnnouncedWallets);
  });
}

export function WalletModal({ open, onClose, onConnected }: Props) {
  const { connect, connectors, isPending, error, variables } = useConnect();
  const { isConnected } = useWalletConnection();
  const { eoaOrdersEnabled } = useRuntimeConfig();

  const handleConnect = (connector: Connector) => {
    const properties = { connector: connector.id };
    capturePostHogEvent("wallet_connection_attempted", properties);
    connect(
      { connector },
      {
        onSuccess: () => capturePostHogEvent("wallet_connected", properties),
        onError: (connectionError) =>
          capturePostHogEvent("wallet_connection_failed", {
            ...properties,
            error_name: connectionError.name,
          }),
      }
    );
  };

  const list = useMemo<ConnectorView[]>(
    () =>
      visibleConnectors(connectors, eoaOrdersEnabled).map((c) => ({
        connector: c,
        ...describe(c),
      })),
    [connectors, eoaOrdersEnabled]
  );

  useEffect(() => {
    if (open && isConnected) {
      onConnected?.();
      onClose();
    }
  }, [open, isConnected, onConnected, onClose]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={eoaOrdersEnabled ? "Connect a wallet" : "Connect a Safe wallet"}
      size="sm"
    >
      <div className="flex flex-col gap-3 p-5">
        <p className="border border-ink bg-paper-2 px-3 py-2.5 text-sm">
          {eoaOrdersEnabled ? (
            <>
              Using a <strong>Safe</strong>? Open the dapp inside the Safe app, or connect it via
              WalletConnect.
            </>
          ) : (
            <>
              Polyswap currently only supports <strong>Safe wallets</strong>. Open the dapp inside
              the Safe app, or connect via WalletConnect from your Safe wallet.
            </>
          )}
        </p>

        <ul className="mt-2 flex flex-col gap-2">
          {list.map(({ connector, label, blurb }) => {
            const pending = isPending && variables?.connector === connector;
            return (
              <li key={connector.uid}>
                <button
                  type="button"
                  onClick={() => handleConnect(connector)}
                  disabled={isPending}
                  className={cn(
                    "flex w-full items-start justify-between gap-4 border border-ink bg-paper-2 px-4 py-3 text-left",
                    "hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-60"
                  )}
                >
                  <div className="flex items-start gap-3">
                    {connector.icon && (
                      // eslint-disable-next-line @next/next/no-img-element -- EIP-6963 icons are data URIs
                      <img src={connector.icon} alt="" className="mt-1 size-6" />
                    )}
                    <div>
                      <p className="font-serif text-lg">{label}</p>
                      <p className="text-xs text-ink-3">{blurb}</p>
                    </div>
                  </div>
                  <span className="mt-1 text-ink-3" aria-hidden>
                    {pending ? (
                      <span className="num text-xs">…</span>
                    ) : (
                      <Icon.arrowRight size={16} />
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {error && <ErrorAlert>{error.message}</ErrorAlert>}

        <Button variant="paper" size="md" onClick={onClose} className="mt-3 w-full">
          Cancel
        </Button>
      </div>
    </Modal>
  );
}
