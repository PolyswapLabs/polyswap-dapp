"use client";

import { createConfig } from "wagmi";
import { polygon } from "wagmi/chains";
import { injected, safe, walletConnect } from "wagmi/connectors";
import { resilientHttp } from "@/shared/rpc/resilientHttp";

const projectId = process.env.NEXT_PUBLIC_WC_PROJECT_ID;
if (!projectId) {
  throw new Error("NEXT_PUBLIC_WC_PROJECT_ID is not defined");
}

export const config = createConfig({
  chains: [polygon],
  // EIP-6963 discovery surfaces browser wallets (MetaMask, Rabby…) for EOA
  // orders. WalletModal only lists them when EOA orders are enabled.
  multiInjectedProviderDiscovery: true,
  transports: {
    [polygon.id]: resilientHttp(process.env.NEXT_PUBLIC_RPC_URL),
  },
  ssr: true,
  connectors: [
    safe({
      // Override wagmi's 10ms upstream default — too short for a typical iframe boot.
      // See https://github.com/wevm/wagmi/blob/main/packages/connectors/src/safe.ts
      unstable_getInfoTimeout: 1000,
      // Anchored regexes — old config had `/app\.safe\.global$/` which matches
      // "evil-app.safe.global". Keep it tight.
      allowedDomains: [/^app\.safe\.global$/, /^safe\.global$/],
      debug: process.env.NODE_ENV !== "production",
    }),
    // Fallback for browser wallets that don't announce themselves via EIP-6963.
    injected(),
    walletConnect({
      projectId,
      metadata: {
        name: "Polyswap",
        description: "Conditional orders with Polymarket predictions",
        url: typeof window !== "undefined" ? window.location.origin : "",
        icons: [typeof window !== "undefined" ? `${window.location.origin}/favicon.ico` : ""],
      },
      showQrModal: true,
    }),
  ],
});
