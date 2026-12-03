import { getAddress, parseAbi, parseEventLogs, type Hex, type PublicClient } from "viem";
import { sentinelRepository } from "@/backend/db/sentinelRepository";
import { createLogger } from "@/backend/logger";
import { getPolymarketOrderService } from "@/backend/polymarket/clob";
import { getTradingConfig } from "@/backend/polymarket/config";
import { hasConsumedFillGate } from "@/backend/polymarket/orders";
import { getPublicClient } from "@/backend/rpc/clients";

const log = createLogger("sentinel-matches");
const fillAbi = parseAbi([
  "event OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint8 side, uint256 tokenId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee, bytes32 builder, bytes32 metadata)",
]);

/** Polygon supplies the exact collateral units and fill order. The CLOB supplies the match time. */
export async function resolveTriggerMatch(
  client: Pick<PublicClient, "getTransactionReceipt">,
  exchange: string,
  orderHash: string,
  makerAmount: bigint,
  matches: ReadonlyMap<Hex, Date>
): Promise<Date | null> {
  const expectedExchange = getAddress(exchange);
  const wanted = orderHash.toLowerCase();
  const fills = [];
  for (const [hash, matchedAt] of matches) {
    const receipt = await client.getTransactionReceipt({ hash });
    const logs = parseEventLogs({
      abi: fillAbi,
      logs: receipt.logs.filter((log) => getAddress(log.address) === expectedExchange),
    });
    const amount = logs.reduce(
      (sum, { args }) =>
        args.orderHash.toLowerCase() === wanted ? sum + args.makerAmountFilled : sum,
      0n
    );
    if (receipt.status !== "success" || amount === 0n) {
      throw new Error("Confirmed Polymarket trade is missing its exchange fill");
    }
    fills.push({
      block: receipt.blockNumber,
      index: receipt.transactionIndex,
      amount,
      matchedAt,
    });
  }

  fills.sort((a, b) => Number(a.block - b.block) || a.index - b.index);
  let consumed = 0n;
  for (const fill of fills) {
    consumed += fill.amount;
    if (hasConsumedFillGate(consumed, makerAmount)) return fill.matchedAt;
  }
  return null;
}

export async function syncSentinelMatches(since: Date): Promise<void> {
  const sentinels = await sentinelRepository.getSentinelsAwaitingMatch(since);
  if (!sentinels.length) return;

  const polymarket = getPolymarketOrderService();
  await polymarket.initialize();
  const client = getPublicClient();
  for (const sentinel of sentinels) {
    try {
      const { exchange } = getTradingConfig({
        protocolVersion: sentinel.protocol_version,
        negRisk: sentinel.neg_risk,
        exchangeAddress: sentinel.exchange_address,
      });
      const orderHash = sentinel.polymarket_order_hash;
      const matches = await polymarket.listConfirmedOrderMatches(
        orderHash,
        sentinel.created_at,
        sentinel.conditionId
      );
      const matchedAt = await resolveTriggerMatch(
        client,
        exchange,
        orderHash,
        BigInt(sentinel.polymarket_maker_amount),
        matches
      );
      if (matchedAt) await sentinelRepository.recordTriggerMatch(sentinel.id, matchedAt);
    } catch (error) {
      log.warn(`could not date the trigger for sentinel ${sentinel.id}`, error);
    }
  }
}
