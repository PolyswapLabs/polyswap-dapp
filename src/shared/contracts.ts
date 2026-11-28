import { getAddress, type Address } from "viem";

/** Canonical Polygon ComposableCoW deployment, unless overridden by the environment. */
export const COMPOSABLE_COW: Address = getAddress(
  process.env.COMPOSABLE_COW ??
    process.env.NEXT_PUBLIC_COMPOSABLE_COW ??
    "0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74"
);

/** CoW Protocol GPv2VaultRelayer: settlement pulls the order owner's sell tokens through it. */
export const VAULT_RELAYER: Address = getAddress(
  process.env.VAULT_RELAYER ?? "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110"
);

/** CoW Protocol GPv2Settlement: same address on every chain. */
export const GPV2_SETTLEMENT: Address = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";
