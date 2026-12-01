import assert from "node:assert/strict";
import { test } from "node:test";
import type { Connector } from "wagmi";
import { visibleConnectors } from "@/components/modals/WalletModal";

const connector = (id: string, type: string) => ({ id, type }) as unknown as Connector;
const ids = (connectors: Connector[]) => visibleConnectors(connectors).map((c) => c.id);

test("browser wallets are always listed, so an EOA user can reconnect to manage orders", () => {
  assert.deepEqual(
    ids([
      connector("safe", "safe"),
      connector("walletConnect", "walletConnect"),
      connector("io.metamask", "injected"),
      connector("injected", "injected"),
    ]),
    ["walletConnect", "io.metamask"]
  );
});

test("the generic injected connector shows only when no wallet announced itself", () => {
  assert.deepEqual(
    ids([connector("walletConnect", "walletConnect"), connector("injected", "injected")]),
    ["walletConnect", "injected"]
  );
});
