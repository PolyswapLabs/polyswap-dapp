"use client";

import { skipToken, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  CowQuoteError,
  fetchCowQuote,
  type CowQuote,
  type CowQuoteParams,
} from "@/client/api/cowApi";

/** Quotes expire quickly. */
const QUOTE_STALE_MS = 30_000;
const QUOTE_AMOUNT_DEBOUNCE_MS = 400;

/** Fetches a CoW Protocol swap quote on the client. Idle while `params` is null. */
export function useQuote(params: CowQuoteParams | null) {
  const sellAmount = params?.sellAmount ?? null;
  const [debouncedSellAmount, setDebouncedSellAmount] = useState<string | null>(null);

  useEffect(() => {
    if (sellAmount === null) {
      setDebouncedSellAmount(null);
      return;
    }
    const timer = setTimeout(() => setDebouncedSellAmount(sellAmount), QUOTE_AMOUNT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [sellAmount]);

  const isDebouncing = params !== null && sellAmount !== debouncedSellAmount;
  const quoteParams = isDebouncing ? null : params;
  return useQuery<CowQuote>({
    queryKey: [
      "cow-quote",
      quoteParams?.sellToken,
      quoteParams?.buyToken,
      quoteParams?.sellAmount,
      quoteParams?.userAddress,
    ],
    queryFn: quoteParams ? ({ signal }) => fetchCowQuote(quoteParams, signal) : skipToken,
    staleTime: QUOTE_STALE_MS,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) => {
      if (error instanceof CowQuoteError && error.errorType !== null) return false;
      return failureCount < 2;
    },
  });
}
