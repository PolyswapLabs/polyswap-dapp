import type { PublicClient } from "viem";
import { reportStartupCheckFailure } from "@/backend/errorReporting";
import { createLogger } from "@/backend/logger";
import { verifyCowShedDeployment } from "@/shared/cowShed";

const log = createLogger("listener");

/**
 * Verifies the CoW Shed / ComposableCowPoller deployment without blocking startup: Safe orders
 * don't depend on it, and every EOA order's setup is simulated before its draft is saved.
 * A failure (a mismatch or an RPC error) is reported instead. True when the check passed.
 */
export async function checkCowShedDeployment(
  client: Pick<PublicClient, "readContract">,
  report: typeof reportStartupCheckFailure = reportStartupCheckFailure
): Promise<boolean> {
  try {
    await verifyCowShedDeployment(client);
    log.info("CoW Shed / ComposableCowPoller deployment verified");
    return true;
  } catch (error) {
    report("CoW Shed deployment check", error);
    return false;
  }
}
