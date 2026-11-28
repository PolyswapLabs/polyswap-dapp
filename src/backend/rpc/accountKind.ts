import { parseAbi, type Address, type Hex, type PublicClient } from "viem";

/**
 * - `safe`: the account owns its orders (ExtensibleFallbackHandler flow).
 * - `eoa`: orders are owned by the account's CoW Shed (see `src/shared/cowShed.ts`).
 * - `unsupported`: any other smart account.
 */
export type AccountKind = "safe" | "eoa" | "unsupported";

const safeAbi = parseAbi([
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
]);

/** EIP-7702 delegation designator: 0xef0100 ‖ 20-byte delegate address. */
const EIP7702_DESIGNATOR = /^0xef0100[0-9a-f]{40}$/i;

/** True for plain EOAs (no code) and EIP-7702 delegated EOAs. */
export function isEoaCode(code: Hex | undefined): boolean {
  return !code || code === "0x" || EIP7702_DESIGNATOR.test(code);
}

export async function detectAccountKind(
  client: Pick<PublicClient, "getCode" | "readContract">,
  address: Address
): Promise<AccountKind> {
  if (isEoaCode(await client.getCode({ address }))) return "eoa";
  try {
    await Promise.all([
      client.readContract({ address, abi: safeAbi, functionName: "getThreshold" }),
      client.readContract({ address, abi: safeAbi, functionName: "getOwners" }),
    ]);
    return "safe";
  } catch {
    return "unsupported";
  }
}
