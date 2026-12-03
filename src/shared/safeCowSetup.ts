import {
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  parseAbi,
  toFunctionSelector,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { COMPOSABLE_COW } from "@/shared/contracts";

const EXTENSIBLE_FALLBACK_HANDLER = getAddress(
  process.env.EXTENSIBLE_FALLBACK_HANDLER ??
    process.env.NEXT_PUBLIC_EXTENSIBLE_FALLBACK_HANDLER ??
    "0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5"
);
const FALLBACK_HANDLER_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";

const fallbackManagerAbi = parseAbi(["function setFallbackHandler(address handler)"]);
const verifierMuxerAbi = parseAbi([
  "function domainVerifiers(address safe, bytes32 domainSeparator) view returns (address)",
  "function setDomainVerifier(bytes32 domainSeparator, address verifier)",
]);
const composableCowDomainAbi = parseAbi(["function domainSeparator() view returns (bytes32)"]);
const setFallbackHandlerSelector = toFunctionSelector(fallbackManagerAbi[0]);
const setDomainVerifierSelector = toFunctionSelector(verifierMuxerAbi[1]);

/** Plans the Safe self-calls needed before creating a ComposableCoW order. */
export async function buildSafeCowSetup(
  client: Pick<PublicClient, "getStorageAt" | "readContract">,
  safe: Address
) {
  const [handlerSlot, domain] = await Promise.all([
    client.getStorageAt({ address: safe, slot: FALLBACK_HANDLER_SLOT }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: composableCowDomainAbi,
      functionName: "domainSeparator",
    }),
  ]);
  if (!handlerSlot) throw new Error("Could not read the Safe's fallback handler.");
  const currentHandler = getAddress(`0x${handlerSlot.slice(-40)}`);

  // The verifier mapping lives in the handler and can be read before the Safe installs it.
  const verifier = await client.readContract({
    address: EXTENSIBLE_FALLBACK_HANDLER,
    abi: verifierMuxerAbi,
    functionName: "domainVerifiers",
    args: [safe, domain],
  });
  return {
    fallbackSetupTx: isAddressEqual(currentHandler, EXTENSIBLE_FALLBACK_HANDLER)
      ? null
      : {
          to: safe,
          data: encodeFunctionData({
            abi: fallbackManagerAbi,
            functionName: "setFallbackHandler",
            args: [EXTENSIBLE_FALLBACK_HANDLER],
          }),
          value: "0",
        },
    domainVerifierSetupTx: isAddressEqual(verifier, COMPOSABLE_COW)
      ? null
      : {
          to: safe,
          data: encodeFunctionData({
            abi: verifierMuxerAbi,
            functionName: "setDomainVerifier",
            args: [domain, COMPOSABLE_COW],
          }),
          value: "0",
        },
  };
}

export function safeCowSetupAction(
  call: { to: Address; data?: Hex },
  safe: Address
): "fallbackHandler" | "domainVerifier" | undefined {
  if (!isAddressEqual(call.to, safe)) return;
  const selector = call.data?.slice(0, 10);
  if (selector === setFallbackHandlerSelector) return "fallbackHandler";
  if (selector === setDomainVerifierSelector) return "domainVerifier";
}
