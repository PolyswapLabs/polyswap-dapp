import { encodeFunctionData, erc20Abi, maxUint256, type Address, type Hex } from "viem";
import { getPublicClient } from "../listener/blockchainProvider";
import type { ConditionalOrderParams, PolyswapOrderData } from "../interfaces/PolyswapOrder";
import { CowAppDataService } from "./cowAppDataService";
import {
  COMPOSABLE_COW_ADDRESS,
  TransactionEncodingService,
  VAULT_RELAYER_ADDRESS,
  getPolyswapHandlerAddress,
} from "./transactionEncodingService";
import {
  COMPOSABLE_COW_POLLER,
  cowShedAddress,
  encodeRegisterFromShed,
  pollFundsHook,
  pollerScheduleId,
  shedCall,
  shedTransaction,
} from "@/lib/cowShed";

export interface TxCall {
  to: Address;
  data: Hex;
  value: string;
}

export interface CowShedOrder {
  /** The account's CoW Shed: the on-chain order owner. */
  owner: Address;
  params: ConditionalOrderParams;
  appData: Hex;
  pollerScheduleId: Hex;
  shedDeployed: boolean;
  /** Account → poller allowance so `pollFunds` can pull the sell amount; null when already sufficient. */
  approvalTx: TxCall | null;
  /** Single tx registering the funding schedule, approving the VaultRelayer and creating the order. */
  setupTx: TxCall;
}

function approveMax(spender: Address): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, maxUint256],
  });
}

/**
 * Builds an EOA order owned by the account's CoW Shed and funded just-in-time by
 * the ComposableCowPoller (same flow as CoW Swap's TWAP for EOAs). Throws when the
 * hooked appData can't be registered or the setup transaction would revert.
 */
export async function prepareCowShedOrder(input: {
  account: Address;
  negRisk: boolean;
  order: Omit<PolyswapOrderData, "receiver" | "appData">;
}): Promise<CowShedOrder> {
  const { account, negRisk, order } = input;
  const owner = cowShedAddress(account);
  const salt = TransactionEncodingService.newSalt();
  const handler = getPolyswapHandlerAddress(negRisk);
  const scheduleId = pollerScheduleId({ funder: account, handler, owner, salt });

  // The pre-hook must be known to solvers: no fallback to a hook-less appData.
  const { appDataHash: appData } = await CowAppDataService.createRegistered({
    preHooks: [pollFundsHook(scheduleId)],
  });

  const params = TransactionEncodingService.createConditionalOrderParams(
    { ...order, receiver: account, appData },
    { negRisk, salt }
  );

  const client = getPublicClient();
  const sellToken = order.sellToken as Address;
  const sellAmount = BigInt(order.sellAmount);
  const [shedCode, shedAllowance, accountAllowance] = await Promise.all([
    client.getCode({ address: owner }),
    client.readContract({
      address: sellToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, VAULT_RELAYER_ADDRESS],
    }),
    client.readContract({
      address: sellToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, COMPOSABLE_COW_POLLER],
    }),
  ]);
  const shedDeployed = Boolean(shedCode && shedCode !== "0x");

  // Same ordering as CoW Swap's `getEoaTwapOrderShedCalls`.
  const calls = [
    shedCall(
      COMPOSABLE_COW_POLLER,
      encodeRegisterFromShed({
        handler,
        funder: account,
        owner,
        salt,
        staticInput: params.staticInput as Hex,
      })
    ),
    ...(shedAllowance < sellAmount ? [shedCall(sellToken, approveMax(VAULT_RELAYER_ADDRESS))] : []),
    shedCall(
      COMPOSABLE_COW_ADDRESS,
      TransactionEncodingService.encodeCreateWithContextCallData(params) as Hex
    ),
  ];
  const setup = shedTransaction(account, shedDeployed, calls);

  // Catches misconfiguration (wrong factory/poller, bad calldata) before a draft is stored.
  await client.call({ account, to: setup.to, data: setup.data });

  return {
    owner,
    params,
    appData,
    pollerScheduleId: scheduleId,
    shedDeployed,
    approvalTx:
      accountAllowance < sellAmount
        ? { to: sellToken, data: approveMax(COMPOSABLE_COW_POLLER), value: "0" }
        : null,
    setupTx: { ...setup, value: "0" },
  };
}
