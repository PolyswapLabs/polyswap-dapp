import { erc20Abi, type Address, type Hex } from "viem";
import type {
  ConditionalOrderParams,
  CowShedOrderTxs,
  OrderOwnership,
  PolyswapOrderData,
  SafeOrderTxs,
} from "@/backend/interfaces/PolyswapOrder";
import { cowShedOwnership, safeOwnership } from "@/backend/orders/orderOwnership";
import { getPolyswapHandlerAddress, type TradingContext } from "@/backend/polymarket/config";
import { getPublicClient } from "@/backend/rpc/clients";
import {
  createCowAppDataHashOrDefault,
  createRegisteredCowAppDataHash,
} from "@/backend/services/cowAppDataService";
import { buildFallbackHandlerSetupTx } from "@/backend/services/safeFallbackHandlerService";
import {
  createConditionalOrderParams,
  encodeApproveMaxCalldata,
  encodeCreateWithContextCallData,
  newOrderSalt,
} from "@/backend/services/transactionEncodingService";
import { COMPOSABLE_COW, VAULT_RELAYER } from "@/shared/contracts";
import {
  COMPOSABLE_COW_POLLER,
  encodeRegisterFromShed,
  pollFundsHook,
  shedCall,
  shedTransaction,
} from "@/shared/cowShed";

/** Order terms fixed before the wallet kind is known. */
export type OrderTerms = Omit<PolyswapOrderData, "receiver" | "appData">;

/** A conditional order ready to save as a draft, with the transactions authorising it. */
export interface PreparedOrder {
  ownership: OrderOwnership;
  params: ConditionalOrderParams;
  appData: Hex;
  txs: SafeOrderTxs | CowShedOrderTxs;
}

/** The Safe owns the order and holds the sell tokens; the VaultRelayer pulls them at settlement. */
export async function prepareSafeOrder(
  safe: Address,
  terms: OrderTerms,
  trading: TradingContext
): Promise<PreparedOrder> {
  const appData = await createCowAppDataHashOrDefault();
  const ownership = safeOwnership(safe);
  const params = createConditionalOrderParams(
    { ...terms, receiver: ownership.receiver, appData },
    trading
  );
  const createTx = {
    to: COMPOSABLE_COW,
    data: encodeCreateWithContextCallData(params),
    value: "0",
  };
  return {
    ownership,
    params,
    appData,
    txs: {
      kind: "safe",
      tx: createTx,
      batchTx: [
        {
          to: terms.sellToken as Address,
          data: encodeApproveMaxCalldata(VAULT_RELAYER),
          value: "0",
        },
        createTx,
      ],
      // Fresh Safes haven't installed CoW's ExtensibleFallbackHandler yet. The frontend prepends
      // this self-call to whichever path it submits. Null when not needed or detection failed.
      fallbackSetupTx: await buildFallbackHandlerSetupTx(safe),
      vaultRelayer: VAULT_RELAYER,
    },
  };
}

/**
 * The EOA's CoW Shed owns the order and the sell tokens stay in the EOA until settlement, where
 * the order's `pollFunds` pre-hook has the ComposableCowPoller pull them into the shed (same flow
 * as CoW Swap's TWAP for EOAs). Throws when the hooked appData can't be registered or the setup
 * transaction would revert.
 */
export async function prepareCowShedOrder(
  account: Address,
  terms: OrderTerms,
  trading: TradingContext
): Promise<PreparedOrder> {
  const order = { handler: getPolyswapHandlerAddress(trading), salt: newOrderSalt() };
  const ownership = cowShedOwnership(account, order);
  const shed = ownership.owner as Address;
  const scheduleId = ownership.pollerScheduleId as Hex;

  // Solvers must know the pre-hook, so there is no fallback to a hook-less default appData.
  const appData = await createRegisteredCowAppDataHash({ preHooks: [pollFundsHook(scheduleId)] });
  const params = createConditionalOrderParams(
    { ...terms, receiver: ownership.receiver, appData },
    { ...trading, salt: order.salt }
  );

  const client = getPublicClient();
  const sellToken = terms.sellToken as Address;
  const sellAmount = BigInt(terms.sellAmount);
  const allowance = (holder: Address, spender: Address) =>
    client.readContract({
      address: sellToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [holder, spender],
    });
  const [shedCode, shedAllowance, accountAllowance] = await Promise.all([
    client.getCode({ address: shed }),
    allowance(shed, VAULT_RELAYER),
    allowance(account, COMPOSABLE_COW_POLLER),
  ]);
  const shedDeployed = Boolean(shedCode && shedCode !== "0x");

  // Same ordering as CoW Swap's `getEoaTwapOrderShedCalls`.
  const setup = shedTransaction(account, shedDeployed, [
    shedCall(
      COMPOSABLE_COW_POLLER,
      encodeRegisterFromShed({
        ...order,
        funder: account,
        owner: shed,
        staticInput: params.staticInput as Hex,
      })
    ),
    ...(shedAllowance < sellAmount
      ? [shedCall(sellToken, encodeApproveMaxCalldata(VAULT_RELAYER))]
      : []),
    shedCall(COMPOSABLE_COW, encodeCreateWithContextCallData(params)),
  ]);

  // Catches misconfiguration (wrong factory or poller, bad calldata) before a draft is stored.
  await client.call({ account, to: setup.to, data: setup.data });

  return {
    ownership,
    params,
    appData,
    txs: {
      kind: "cowshed",
      shed,
      shedDeployed,
      poller: COMPOSABLE_COW_POLLER,
      approvalTx:
        accountAllowance < sellAmount
          ? {
              to: sellToken,
              data: encodeApproveMaxCalldata(COMPOSABLE_COW_POLLER),
              value: "0",
            }
          : null,
      setupTx: { ...setup, value: "0" },
    },
  };
}
