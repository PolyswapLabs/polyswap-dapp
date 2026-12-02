import { erc1155Abi, formatUnits, parseAbiItem, type Address, type PublicClient } from "viem";
import { PROTOCOL_VERSIONS, type ProtocolVersion } from "@/shared/polymarket/protocol";
import { readPositiveInt } from "@/backend/utils/env";
import { getTradingConfig } from "./config";
import { PolymarketDataClient, type PolymarketPosition } from "./data";

export interface InventoryPosition {
  assetId: string;
  protocolVersion: ProtocolVersion;
  balance: bigint;
  metadata?: PolymarketPosition;
}

interface InventoryReadOptions {
  onApiError?: (error: unknown) => void;
  onScanError?: (error: unknown, protocolVersion?: ProtocolVersion) => void;
  lookbackBlocks?: bigint;
  /** Resolved markets cannot be sold, so the seller spends no RPC calls on them. */
  skipRedeemable?: boolean;
}

const DEFAULT_LOOKBACK_BLOCKS = 2000n;
const DEFAULT_LOG_BATCH_SIZE = 100;
const TRANSFER_SCAN_OVERLAP_BLOCKS = 3n;
/** Bounds RPC concurrency for large portfolios. */
const BALANCE_READ_CONCURRENCY = 10;

export const TRANSFER_SINGLE = parseAbiItem(
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)"
);
export const TRANSFER_BATCH = parseAbiItem(
  "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)"
);

export function getPositionLedgers(): Address[] {
  return PROTOCOL_VERSIONS.map(
    (protocolVersion) => getTradingConfig({ protocolVersion, negRisk: false }).ledger
  );
}

export function inventoryKey(protocol: ProtocolVersion, assetId: string): string {
  return `${protocol}:${assetId}`;
}

interface TransferScan {
  fromBlock: bigint;
  throughBlock: bigint;
  lastReceivedAt: Map<string, bigint>;
}

type TransferReceipt = { id: bigint; block: bigint };

/** Read-only inventory shared by the seller and diagnostics; ledger balances are authoritative. */
export class PolymarketInventory {
  private lastDiscoveredPositions: Pick<PolymarketPosition, "assetId" | "redeemable">[] = [];
  private readonly transferScans = new Map<string, TransferScan>();

  constructor(
    private readonly client: PublicClient,
    private readonly owner: Address,
    private readonly data = new PolymarketDataClient()
  ) {}

  async balance(assetId: string, protocolVersion: ProtocolVersion): Promise<bigint> {
    return this.client.readContract({
      address: getTradingConfig({ protocolVersion, negRisk: false }).ledger,
      abi: erc1155Abi,
      functionName: "balanceOf",
      args: [this.owner, BigInt(assetId)],
    });
  }

  async read(options: InventoryReadOptions = {}): Promise<InventoryPosition[]> {
    const positions = await this.fetchApiPositions(options.onApiError);
    // An API outage can outlast the transfer scan's lookback. Keep known IDs, and use
    // only current API metadata for pricing so the fallback uses the live order book.
    if (positions !== null) {
      this.lastDiscoveredPositions = positions.map(({ assetId, redeemable }) => ({
        assetId,
        redeemable,
      }));
    }
    const metadata = new Map(positions?.map((position) => [position.assetId, position]));
    const knownPositions = this.lastDiscoveredPositions;
    const knownAssetIds = knownPositions.map((position) => position.assetId);
    const skipped = new Set(
      options.skipRedeemable
        ? knownPositions
            .filter((position) => position.redeemable)
            .map((position) => position.assetId)
        : []
    );
    const currentBlock = await this.client.getBlockNumber().catch((error: unknown) => {
      options.onScanError?.(error);
      return undefined;
    });
    const lookback = options.lookbackBlocks ?? DEFAULT_LOOKBACK_BLOCKS;
    const fromBlock =
      currentBlock !== undefined && currentBlock > lookback ? currentBlock - lookback : 0n;

    const inventories = await Promise.all(
      PROTOCOL_VERSIONS.map(async (protocolVersion) => {
        const ledger = getTradingConfig({ protocolVersion, negRisk: false }).ledger;
        const received =
          currentBlock === undefined
            ? []
            : await this.scanReceivedAssetIds(ledger, fromBlock, currentBlock, (error) =>
                options.onScanError?.(error, protocolVersion)
              );
        // API IDs are checked in both ledgers; a market's current version cannot
        // identify the ledger of an existing holding after a position migration.
        const assets = [...new Set([...knownAssetIds, ...received])].filter(
          (assetId) => !skipped.has(assetId)
        );
        const held = await this.readNonZeroBalances(assets, protocolVersion);
        return held.map((position) => ({
          ...position,
          metadata: metadata.get(position.assetId),
        }));
      })
    );
    return inventories.flat();
  }

  private async fetchApiPositions(
    onApiError: InventoryReadOptions["onApiError"]
  ): Promise<PolymarketPosition[] | null> {
    try {
      return await this.data.fetchPositions(this.owner);
    } catch (error) {
      if (!onApiError) throw error;
      onApiError(error);
      return null;
    }
  }

  /**
   * Supplementary discovery: a failed log request is reported, never thrown, so it cannot
   * discard API inventory or the successful scans of either ledger.
   */
  private async scanReceivedAssetIds(
    ledger: Address,
    fromBlock: bigint,
    toBlock: bigint,
    onError: (error: unknown) => void
  ): Promise<string[]> {
    const filter = { address: ledger, args: { to: this.owner } };
    const results = await Promise.all([
      this.scanTransferWindows(`${ledger}:single`, fromBlock, toBlock, onError, async (range) => {
        const logs = await this.client.getLogs({ ...filter, ...range, event: TRANSFER_SINGLE });
        return logs.flatMap((log) =>
          typeof log.args.id === "bigint" ? [{ id: log.args.id, block: log.blockNumber }] : []
        );
      }),
      this.scanTransferWindows(`${ledger}:batch`, fromBlock, toBlock, onError, async (range) => {
        const logs = await this.client.getLogs({ ...filter, ...range, event: TRANSFER_BATCH });
        return logs.flatMap((log) =>
          (log.args.ids ?? []).map((id) => ({ id, block: log.blockNumber }))
        );
      }),
    ]);
    return results.flat();
  }

  private async scanTransferWindows(
    key: string,
    fromBlock: bigint,
    toBlock: bigint,
    onError: (error: unknown) => void,
    readWindow: (range: { fromBlock: bigint; toBlock: bigint }) => Promise<TransferReceipt[]>
  ): Promise<string[]> {
    const previous = this.transferScans.get(key);
    const cached =
      previous && fromBlock >= previous.fromBlock && toBlock >= previous.throughBlock
        ? previous
        : undefined;
    const lastReceivedAt = new Map(
      [...(cached?.lastReceivedAt ?? [])].filter(([, block]) => block >= fromBlock)
    );
    let throughBlock = cached?.throughBlock ?? fromBlock - 1n;
    const batchSize = BigInt(readPositiveInt("BATCH_SIZE", DEFAULT_LOG_BATCH_SIZE));

    // Revisit the latest scanned blocks when the head moves, so recent replacements
    // on Polygon can be discovered. An unchanged head needs no repeat requests.
    if (throughBlock < toBlock) {
      const overlapStart = throughBlock + 1n - TRANSFER_SCAN_OVERLAP_BLOCKS;
      let start = overlapStart > fromBlock ? overlapStart : fromBlock;
      while (start <= toBlock) {
        const batchEnd = start + batchSize - 1n;
        const end = batchEnd < toBlock ? batchEnd : toBlock;
        try {
          for (const { id, block } of await readWindow({ fromBlock: start, toBlock: end })) {
            const assetId = id.toString();
            const prior = lastReceivedAt.get(assetId);
            if (prior === undefined || block > prior) lastReceivedAt.set(assetId, block);
          }
        } catch (error) {
          // Keep the successful windows and retry this gap on the next pass.
          onError(error);
          break;
        }
        if (end > throughBlock) throughBlock = end;
        start = end + 1n;
      }
    }

    if (
      this.transferScans.get(key) === previous &&
      (!previous || toBlock >= previous.throughBlock)
    ) {
      this.transferScans.set(key, { fromBlock, throughBlock, lastReceivedAt });
    }
    return [...lastReceivedAt.keys()];
  }

  private async readNonZeroBalances(
    assets: string[],
    protocolVersion: ProtocolVersion
  ): Promise<InventoryPosition[]> {
    const held: InventoryPosition[] = [];
    for (let offset = 0; offset < assets.length; offset += BALANCE_READ_CONCURRENCY) {
      const balances = await Promise.all(
        assets.slice(offset, offset + BALANCE_READ_CONCURRENCY).map(async (assetId) => ({
          assetId,
          protocolVersion,
          balance: await this.balance(assetId, protocolVersion),
        }))
      );
      held.push(...balances.filter((position) => position.balance > 0n));
    }
    return held;
  }
}

export function sharesFromBalance(balance: bigint): string {
  return formatUnits(balance, 6);
}
