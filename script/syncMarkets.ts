#!/usr/bin/env tsx
import "dotenv/config";
import { MarketSyncService } from "../src/backend/services/marketSyncService";

const result = await MarketSyncService.updateMarkets();
process.exit(result.status === "completed" && result.stats.failed === 0 ? 0 : 1);
