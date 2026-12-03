import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { toPolymarketSentinelRow } from "./rowMappers";
import type { PolymarketSentinelRow } from "@/backend/interfaces/PolyswapOrder";
import type { ProtocolVersion } from "@/shared/polymarket/protocol";

export const sentinelRepository = {
  // ============================================================
  // Shared Polymarket sentinels
  // ============================================================

  async findReusableSentinel(input: {
    marketId: string;
    protocolVersion: ProtocolVersion;
    tokenId: string;
    priceCents: number;
    postOnly: boolean;
    minimumExpiration: Date;
  }): Promise<PolymarketSentinelRow | null> {
    const row = await prisma.polymarketSentinel.findFirst({
      where: {
        marketId: input.marketId,
        protocolVersion: input.protocolVersion,
        tokenId: input.tokenId,
        priceCents: input.priceCents,
        postOnly: input.postOnly,
        status: { in: ["prepared", "activating", "live"] },
        expiration: { gte: input.minimumExpiration },
      },
      orderBy: { epoch: "desc" },
    });
    return row ? toPolymarketSentinelRow(row) : null;
  },

  async getNextSentinelEpoch(input: {
    marketId: string;
    protocolVersion: ProtocolVersion;
    tokenId: string;
    priceCents: number;
  }): Promise<number> {
    const latest = await prisma.polymarketSentinel.findFirst({
      where: {
        marketId: input.marketId,
        protocolVersion: input.protocolVersion,
        tokenId: input.tokenId,
        priceCents: input.priceCents,
      },
      orderBy: { epoch: "desc" },
      select: { epoch: true },
    });
    return (latest?.epoch ?? 0) + 1;
  },

  async createPreparedSentinel(input: {
    marketId: string;
    protocolVersion: ProtocolVersion;
    tokenId: string;
    outcomeSelected: string;
    priceCents: number;
    negRisk: boolean;
    postOnly: boolean;
    epoch: number;
    polymarketOrderHash: string;
    polymarketMakerAmount: string;
    signedOrder: unknown;
    exchangeAddress: string;
    signedOrderFormat: string;
    expiration: Date;
  }): Promise<PolymarketSentinelRow> {
    const row = await prisma.polymarketSentinel.create({
      data: {
        marketId: input.marketId,
        protocolVersion: input.protocolVersion,
        tokenId: input.tokenId,
        outcomeSelected: input.outcomeSelected,
        priceCents: input.priceCents,
        negRisk: input.negRisk,
        postOnly: input.postOnly,
        epoch: input.epoch,
        polymarketOrderHash: input.polymarketOrderHash,
        polymarketMakerAmount: new Prisma.Decimal(input.polymarketMakerAmount),
        signedOrder: input.signedOrder as Prisma.InputJsonValue,
        exchangeAddress: input.exchangeAddress,
        signedOrderFormat: input.signedOrderFormat,
        expiration: input.expiration,
        status: "prepared",
      },
    });
    return toPolymarketSentinelRow(row);
  },

  async getSentinelById(id: number): Promise<PolymarketSentinelRow | null> {
    const row = await prisma.polymarketSentinel.findUnique({ where: { id } });
    return row ? toPolymarketSentinelRow(row) : null;
  },

  /** Only one listener invocation may submit a shared sentinel. */
  async claimSentinelActivation(id: number, transactionHash: string): Promise<boolean> {
    const staleActivation = new Date(Date.now() - 5 * 60 * 1000);
    const result = await prisma.polymarketSentinel.updateMany({
      where: {
        id,
        OR: [{ status: "prepared" }, { status: "activating", updatedAt: { lt: staleActivation } }],
      },
      data: {
        status: "activating",
        activationTxHash: transactionHash,
        lastError: null,
        updatedAt: new Date(),
      },
    });
    return result.count === 1;
  },

  async markSentinelLive(id: number): Promise<void> {
    await prisma.polymarketSentinel.update({
      where: { id },
      data: {
        status: "live",
        activatedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      },
    });
  },

  async releaseSentinelActivation(id: number, error: string): Promise<void> {
    await prisma.polymarketSentinel.updateMany({
      where: { id, status: "activating" },
      data: { status: "prepared", lastError: error, updatedAt: new Date() },
    });
  },

  async markSentinelFailed(id: number, error: string): Promise<void> {
    await prisma.polymarketSentinel.update({
      where: { id },
      data: { status: "failed", lastError: error, updatedAt: new Date() },
    });
  },

  async getSentinelsAwaitingMatch(since: Date) {
    const rows = await prisma.polymarketSentinel.findMany({
      where: {
        filledAt: null,
        status: { in: ["live", "filled"] },
        orders: { some: { createdAt: { gte: since }, status: { in: ["live", "filled"] } } },
      },
      include: { market: { select: { conditionId: true } } },
    });
    return rows.map((row) => ({
      ...toPolymarketSentinelRow(row),
      conditionId: row.market.conditionId,
    }));
  },

  async recordTriggerMatch(id: number, matchedAt: Date): Promise<void> {
    await prisma.polymarketSentinel.updateMany({
      where: { id, filledAt: null, status: { in: ["live", "filled"] } },
      data: { status: "filled", filledAt: matchedAt, updatedAt: new Date() },
    });
  },

  async markSentinelFilled(id: number): Promise<void> {
    await prisma.polymarketSentinel.updateMany({
      where: { id, status: { in: ["activating", "live"] } },
      data: { status: "filled", updatedAt: new Date() },
    });
  },
};
