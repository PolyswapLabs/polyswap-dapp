"use client";

import { useState } from "react";
import { Icon } from "@/components/icons";
import { Button } from "@/components/primitives/Button";
import { cn } from "@/utils/cn";
import { useWalletConnection } from "@/hooks/useWalletConnection";
import { capturePostHogEvent } from "@/client/analytics";

interface Props {
  onConnect: () => void;
  className?: string;
}

/**
 * Compact wallet pill for the masthead.
 * - Disconnected: "Connect wallet" CTA → opens wallet modal.
 * - Connected: shortened address + a hover/click affordance to disconnect.
 */
export function WalletButton({ onConnect, className }: Props) {
  const { isConnected, address, shortAddress, disconnect } = useWalletConnection();
  const [open, setOpen] = useState(false);

  if (!isConnected) {
    return (
      <Button
        variant="ink"
        size="sm"
        onClick={onConnect}
        className={cn("gap-2 whitespace-nowrap max-sm:min-h-11", className)}
      >
        <Icon.wallet size={14} aria-hidden />
        <span className="hidden sm:inline">Connect wallet</span>
        <span className="sm:hidden">Connect</span>
      </Button>
    );
  }

  return (
    <div className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={address}
        className={cn(
          "inline-flex items-center gap-1.5 border border-ink bg-paper px-2 py-1.5 text-xs sm:gap-2 sm:px-3",
          "num font-medium whitespace-nowrap text-ink",
          "hover:bg-paper-3",
          "max-sm:min-h-11 pointer-coarse:min-h-11"
        )}
      >
        <span aria-hidden className="pulse-dot inline-block size-1.5 shrink-0 bg-yes" />
        {shortAddress}
        <Icon.chevronDown size={12} className="shrink-0" aria-hidden />
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            className={cn(
              "absolute right-0 z-50 mt-2 min-w-[180px] border border-ink bg-paper",
              "shadow-stamp"
            )}
          >
            <button
              type="button"
              onClick={() => {
                capturePostHogEvent("wallet_disconnected");
                disconnect();
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-paper-3"
            >
              <Icon.x size={12} aria-hidden /> Disconnect
            </button>
          </div>
        </>
      )}
    </div>
  );
}
