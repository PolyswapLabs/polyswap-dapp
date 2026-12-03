import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RetryNote, SwapHeader } from "@/components/dashboard/SwapDetailSections";
import { Timeline } from "@/components/dashboard/Timeline";
import type { OrderViewModel } from "@/hooks/orders/orderMapper";
import type { DraftSigningState } from "@/hooks/useCancelSwap";

// tsx compiles JSX with the classic runtime, which expects a global React.
Object.assign(globalThis, { React });

test("a retry timestamp of zero renders nothing", () => {
  assert.equal(renderToStaticMarkup(createElement(RetryNote, { retryAt: 0 })), "");
});

const draftOrder: OrderViewModel = {
  id: "7",
  numericId: 7,
  status: "waiting",
  nickname: "Buy USDT if YES ≃ 57%",
  marketId: null,
  side: "YES",
  sellSymbol: "USDC",
  buySymbol: "USDT",
  sellToken: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
  sellAmount: 1,
  sellAmountWei: 1_000_000n,
  sellDecimals: 6,
  ownerType: "safe",
  owner: "0x1111111111111111111111111111111111111111",
  pollerScheduleId: null,
  startTime: new Date(0),
  endTime: new Date(0),
  spark: [],
  threshold: 0.57,
  phase: "draft",
  orderHash: null,
  orderUid: null,
  lastErrorReason: null,
  lastErrorRetryAt: null,
  filledAt: null,
  gateOpenedAt: null,
  triggerMatchedAt: null,
  actualSellAmount: null,
  actualBuyAmount: null,
};

test("the timeline measures the wait from the Polymarket match, with second precision", () => {
  const html = renderToStaticMarkup(
    createElement(Timeline, {
      order: {
        ...draftOrder,
        phase: "filled",
        status: "done",
        startTime: new Date(0),
        gateOpenedAt: new Date(9_000),
        triggerMatchedAt: new Date(3_665_000),
        filledAt: new Date(3_680_000),
      },
    })
  );
  assert.match(html, /1h 1m 5s/);
  assert.match(html, /:\d{2}:05/);
  assert.doesNotMatch(html, /unavailable/);
});

const swapHeader = (
  draftSigning: DraftSigningState | null,
  pendingTx: "create" | "cancel" | null = null,
  fundingIssue: string | null = null
) =>
  renderToStaticMarkup(
    createElement(SwapHeader, {
      order: draftSigning
        ? draftOrder
        : { ...draftOrder, phase: "live", status: fundingIssue ? "ready" : "waiting" },
      marketQuestion: "Will it happen?",
      isTitlePending: false,
      cancellable: !draftSigning,
      draftSigning,
      resuming: false,
      cancelPending: false,
      pendingTx,
      cancelError: null,
      cancelNotice: null,
      fundingIssue,
      onCancel: () => undefined,
      onCheckStatus: () => undefined,
      onResumeSigning: () => undefined,
    })
  );

test("an unsigned draft with saved calls offers to continue signing", () => {
  const html = swapHeader("ready");
  assert.match(html, /DRAFT/);
  assert.match(html, /<button[^>]*>Continue signing/);
  assert.doesNotMatch(html, /Cancel swap|Check status/);
});

test("a confirmed order's cancel button is enabled", () => {
  const html = swapHeader(null);
  assert.match(html, /Cancel swap/);
  assert.doesNotMatch(html, /disabled=""/);
});

test("a funding issue shows the blocked status and the cause beside the swap controls", () => {
  const reason = "Insufficient USDC balance in your Safe.";
  const html = swapHeader(null, null, reason);
  assert.match(html, /BLOCKED/);
  assert.match(html, /role="alert"[^>]*>Insufficient USDC balance in your Safe\./);
  assert.match(html, /Cancel swap/);
});

test("a draft whose creation transaction is pending offers to check on it", () => {
  const html = swapHeader("submitted", "create");
  assert.match(html, /Creation pending · Check status/);
  assert.doesNotMatch(html, /disabled=""/);
  assert.doesNotMatch(html, /Continue signing|Cancel swap/);
});

test("a live order whose cancellation is pending offers to check on it, not to cancel again", () => {
  const html = swapHeader(null, "cancel");
  assert.match(html, /Cancellation pending · Check status/);
  assert.doesNotMatch(html, /Cancel swap/);
});

test("a draft whose transaction confirmed waits for indexing without offering another send", () => {
  const html = swapHeader("confirmed");
  assert.match(html, /Confirmed on-chain/);
  assert.doesNotMatch(html, /<button/);
});

test("a legacy draft without browser signing details does not claim a transaction is pending", () => {
  const html = swapHeader("unavailable");
  assert.match(html, /Signing details are unavailable in this browser/);
  assert.doesNotMatch(html, /Confirming on-chain|<button/);
});
