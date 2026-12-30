import { isRecord } from "@/shared/guards";

const PRICE_HISTORY_URL = "https://data-api.polymarket.com/v2/prices-history";

/** The finest grain that still covers a market's whole life; the default of 12h barely charts new ones. */
const BUCKET_SECONDS = 3 * 60 * 60;

/** The endpoint takes one token per request, so a market list needs one request per chart. */
const MAX_CONCURRENT_REQUESTS = 4;

export interface PriceHistoryPoint {
  /** Unix seconds. */
  t: number;
  /** Price in [0, 1]. */
  p: number;
}

let activeRequests = 0;
const waiters: Array<() => void> = [];

async function withRequestSlot<T>(request: () => Promise<T>): Promise<T> {
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    await new Promise<void>((resolve) => waiters.push(resolve));
  } else activeRequests += 1;
  try {
    return await request();
  } finally {
    const next = waiters.shift();
    if (next) {
      // Transfer the occupied slot directly to the next waiter.
      next();
    } else activeRequests -= 1;
  }
}

/** Full price history of one outcome token, oldest first. Callers clip it to the window they show. */
export async function fetchPriceHistory(tokenId: string): Promise<PriceHistoryPoint[]> {
  const params = new URLSearchParams({
    token_id: tokenId,
    interval: "max",
    bucket_seconds: String(BUCKET_SECONDS),
  });
  const json = await withRequestSlot(async (): Promise<unknown> => {
    const res = await fetch(`${PRICE_HISTORY_URL}?${params}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Polymarket price history failed: ${res.status}`);
    return res.json();
  });
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new Error("Polymarket price history returned an unexpected response");
  }
  const points = json.data as { timestamp: number; price: number }[];
  return points.map(({ timestamp, price }) => ({ t: timestamp, p: price }));
}
