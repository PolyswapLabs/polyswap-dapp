import { isRecord } from "@/shared/guards";

const CLOB_BASE = "https://clob.polymarket.com";

export type ClobSide = "BUY" | "SELL";

export interface ClobPriceRequest {
  token_id: string;
  side: ClobSide;
}

export type ClobPricesResponse = Record<string, Partial<Record<ClobSide, string>>>;

export async function fetchClobPrices(requests: ClobPriceRequest[]): Promise<ClobPricesResponse> {
  if (requests.length === 0) return {};
  const res = await fetch(`${CLOB_BASE}/prices`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requests),
  });
  if (!res.ok) throw new Error(`CLOB /prices failed: ${res.status}`);
  const json: unknown = await res.json();
  if (!isRecord(json)) {
    throw new Error("CLOB /prices returned non-object response");
  }
  return json as ClobPricesResponse;
}

export function getClobPrice(
  prices: ClobPricesResponse,
  tokenId: string | null | undefined,
  side: ClobSide
): number | null {
  if (!tokenId) return null;
  const price = Number(prices[tokenId]?.[side]);
  return Number.isFinite(price) && price > 0 && price <= 1 ? price : null;
}

/** A BUY crosses against the SELL side, so SELL is the relevant live best ask. */
export async function fetchClobBestAsk(tokenId: string): Promise<number | null> {
  const prices = await fetchClobPrices([{ token_id: tokenId, side: "SELL" }]);
  return getClobPrice(prices, tokenId, "SELL");
}
