import { isAddressEqual, type Address, type Hex } from "viem";
import type { OrderOwnership } from "@/backend/interfaces/PolyswapOrder";
import { cowShedAddress, pollerScheduleId } from "@/shared/cowShed";

/** A Safe owns its orders and acts for them. Bought tokens go to `receiver` (the Safe itself). */
export function safeOwnership(safe: Address, receiver: Address = safe): OrderOwnership {
  return { owner: safe, ownerType: "safe", account: safe, receiver, pollerScheduleId: null };
}

/**
 * An EOA's orders are owned by its CoW Shed, settle to the EOA, and are funded at settlement by
 * the ComposableCowPoller schedule identified by (EOA, handler, shed, salt).
 */
export function cowShedOwnership(
  account: Address,
  order: { handler: Address; salt: Hex }
): OrderOwnership {
  const owner = cowShedAddress(account);
  return {
    owner,
    ownerType: "cowshed",
    account,
    receiver: account,
    pollerScheduleId: pollerScheduleId({ funder: account, owner, ...order }),
  };
}

/** Classifies an on-chain order: owned by its receiver's CoW Shed means an EOA order. */
export function ownershipOfOnChainOrder(
  owner: Address,
  receiver: Address,
  order: { handler: Address; salt: Hex }
): OrderOwnership {
  return isAddressEqual(cowShedAddress(receiver), owner)
    ? cowShedOwnership(receiver, order)
    : safeOwnership(owner, receiver);
}
