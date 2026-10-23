"use client";

import { createContext, useContext } from "react";

interface RuntimeConfig {
  orderCreationDisabled: boolean;
  polymarketSentinelPostOnly: boolean;
  eoaOrdersEnabled: boolean;
}

const RuntimeConfigContext = createContext<RuntimeConfig>({
  orderCreationDisabled: false,
  polymarketSentinelPostOnly: true,
  eoaOrdersEnabled: false,
});

export function RuntimeConfigProvider({
  orderCreationDisabled,
  polymarketSentinelPostOnly,
  eoaOrdersEnabled,
  children,
}: RuntimeConfig & { children: React.ReactNode }) {
  return (
    <RuntimeConfigContext.Provider
      value={{ orderCreationDisabled, polymarketSentinelPostOnly, eoaOrdersEnabled }}
    >
      {children}
    </RuntimeConfigContext.Provider>
  );
}

export function useRuntimeConfig(): RuntimeConfig {
  return useContext(RuntimeConfigContext);
}
