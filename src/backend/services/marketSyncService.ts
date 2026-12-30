import { gammaApi } from "@/backend/polymarket/gamma";
import { marketRepository } from "@/backend/db/marketRepository";
import { marketSearch } from "@/backend/db/marketSearch";
import { diffMarkets } from "./marketSyncDiff";
import { createLogger } from "@/backend/logger";
import { readPositiveInt } from "@/backend/utils/env";
import type { Market } from "@/backend/interfaces/Market";

const log = createLogger("market-sync");

const COMPARE_BATCH_SIZE = 1000;

/** Past this many failed writes the database itself is the likely problem, so stop. */
const MAX_FAILED_WRITES = 100;

interface MarketUpdateStats {
  fetched: number;
  upserted: number;
  unchanged: number;
  /** Markets that could not be saved, plus one if removing ended markets failed. */
  failed: number;
  removed: number;
  tagsIndexed: number;
}

/** Prisma puts the reason on the last line of a multi-line message. */
function failureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().split("\n").at(-1) ?? "unknown error";
}

type MarketSyncResult =
  | { status: "completed"; stats: MarketUpdateStats }
  | { status: "already_running" }
  | { status: "failed" };

export class MarketSyncService {
  private static isUpdating = false;

  /**
   * Fetch all active Polymarket markets from Gamma, remove stored markets whose
   * end_date has passed, then upsert the ones that differ from the lean
   * search-index table. Removing first lets new rows reuse the freed space.
   */
  static async updateMarkets(): Promise<MarketSyncResult> {
    if (this.isUpdating) return { status: "already_running" };

    this.isUpdating = true;
    const startedAt = Date.now();
    try {
      log.info("starting market sync");
      const markets = await this.fetchOpenMarkets();
      const now = Date.now();
      const open = markets.filter((m) => m.endDate === null || m.endDate.getTime() >= now);
      const removed = await this.removeEndedMarkets(open);
      const writes = await this.upsertChangedMarkets(open);
      const { tagsIndexed, reindexed } = await this.refreshIndexes();

      const stats: MarketUpdateStats = {
        fetched: markets.length,
        upserted: writes.upserted,
        unchanged: open.length - writes.upserted - writes.failed,
        failed: writes.failed + (removed === null ? 1 : 0),
        removed: removed ?? 0,
        tagsIndexed,
      };
      log.info(
        `sync complete in ${Date.now() - startedAt}ms ` +
          `(upserted=${stats.upserted}, unchanged=${stats.unchanged}, failed=${stats.failed}, removed=${stats.removed}, tags=${stats.tagsIndexed}, reindexed=${reindexed})`
      );
      return { status: "completed", stats };
    } catch (error) {
      log.error("update failed:", error);
      return { status: "failed" };
    } finally {
      this.isUpdating = false;
    }
  }

  private static async fetchOpenMarkets(): Promise<Market[]> {
    log.debug("requesting open markets from Polymarket Gamma");
    const fetchStart = Date.now();
    const markets = await gammaApi.getOpenMarkets({
      endDateMin: new Date().toISOString(),
    });
    log.info(`fetched ${markets.length} markets from Gamma in ${Date.now() - fetchStart}ms`);
    return markets;
  }

  /** Returns null on failure: a cleanup problem must not keep new markets out. */
  private static async removeEndedMarkets(open: Market[]): Promise<number | null> {
    log.debug("removing ended markets");
    try {
      const removed = await marketRepository.removeEndedMarkets(new Set(open.map((m) => m.id)));
      log.info(`removed ${removed} ended markets`);
      return removed;
    } catch (error) {
      log.error("could not remove ended markets:", error);
      return null;
    }
  }

  /**
   * Polymarket sometimes replaces a market: a new id takes the slug and the old
   * id is archived, which the open-market feed never shows. The old row is
   * deleted only once Polymarket confirms that id is closed.
   */
  private static async replaceSlugHolder(market: Market, holderId: string): Promise<void> {
    const holderClosed = await gammaApi.isMarketClosed(holderId);
    const outcome = await marketRepository.takeOverSlug(market, holderId, holderClosed);
    log.info(`market ${market.id} took slug ${market.slug} from ${holderId} (${outcome})`);
  }

  /** Writes the markets that differ from their stored row; one failure does not stop the rest. */
  private static async upsertChangedMarkets(
    markets: Market[]
  ): Promise<{ upserted: number; failed: number }> {
    const concurrency = readPositiveInt("MARKET_UPSERT_CONCURRENCY", 25);
    log.info(`comparing ${markets.length} markets with DB (concurrency=${concurrency})`);
    const upsertStart = Date.now();
    let done = 0;
    let upserted = 0;
    let failed = 0;
    const save = async (market: Market, write: () => Promise<void>) => {
      try {
        await write();
        upserted++;
      } catch (error) {
        failed++;
        log.error(`could not save market ${market.id} (${market.slug}): ${failureReason(error)}`);
        if (failed >= MAX_FAILED_WRITES) {
          throw new Error(`stopped after ${failed} failed market writes`, { cause: error });
        }
      }
    };
    for (let i = 0; i < markets.length; i += COMPARE_BATCH_SIZE) {
      const batch = markets.slice(i, i + COMPARE_BATCH_SIZE);
      const existing = await marketRepository.getMarketsForSync(batch.map((m) => m.id));
      const { changed, searchStale } = diffMarkets(batch, existing);
      await marketRepository.invalidateSearchVectors(searchStale);
      const holders = await marketRepository.findSlugHolders(changed);
      // One at a time: two markets swapping slugs would deadlock on each other's row.
      for (const market of changed) {
        const holderId = holders.get(market.id);
        if (holderId) await save(market, () => this.replaceSlugHolder(market, holderId));
      }
      const others = changed.filter((market) => !holders.has(market.id));
      for (let j = 0; j < others.length; j += concurrency) {
        const chunk = others.slice(j, j + concurrency);
        await Promise.all(chunk.map((m) => save(m, () => marketRepository.upsertMarket(m))));
      }
      done += batch.length;
      const elapsedMs = Date.now() - upsertStart;
      const rate = (done / (elapsedMs / 1000)).toFixed(1);
      const etaMs = ((markets.length - done) / Math.max(done, 1)) * elapsedMs;
      log.debug(
        `sync progress ${done}/${markets.length}, ${upserted} changed ` +
          `(${rate}/s, eta ${Math.round(etaMs / 1000)}s)`
      );
    }
    log.info(
      `upserted ${upserted} changed markets, ${failed} failed, skipped ${markets.length - upserted - failed} unchanged in ${Date.now() - upsertStart}ms`
    );
    return { upserted, failed };
  }

  private static async refreshIndexes(): Promise<{ tagsIndexed: number; reindexed: number }> {
    log.debug("refreshing tag index");
    const tagStart = Date.now();
    const tagsIndexed = await marketSearch.refreshTagIndex();
    log.info(`tag-index refreshed: ${tagsIndexed} unique tags in ${Date.now() - tagStart}ms`);

    log.debug("refreshing search vectors");
    const searchStart = Date.now();
    const reindexed = await marketRepository.refreshMissingSearchVectors();
    log.info(`search-vec refreshed: ${reindexed} rows reindexed in ${Date.now() - searchStart}ms`);

    return { tagsIndexed, reindexed };
  }
}
