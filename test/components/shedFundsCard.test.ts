import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Address } from "viem";
import { ShedFundsCard } from "@/components/dashboard/ShedFundsCard";
import type { ShedFundsRow } from "@/hooks/useShedWithdraw";

// tsx compiles JSX with the classic runtime, which expects a global React.
Object.assign(globalThis, { React });

const row = (overrides: Partial<ShedFundsRow> = {}): ShedFundsRow => ({
  token: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174" as Address,
  symbol: "USDC",
  decimals: 6,
  balance: 5_000_000n,
  withdrawable: 5_000_000n,
  label: "5.00 USDC",
  txPending: false,
  locked: false,
  ...overrides,
});

const card = (rows: ShedFundsRow[]) =>
  renderToStaticMarkup(
    createElement(ShedFundsCard, {
      rows,
      preparing: false,
      error: null,
      onWithdraw: () => undefined,
      onCheckStatus: () => undefined,
    })
  );

test("free shed funds can be withdrawn", () => {
  const html = card([row()]);
  assert.match(html, /Withdraw 5\.00 USDC/);
  assert.doesNotMatch(html, /disabled=""/);
});

test("a pending withdrawal offers to check on it instead of withdrawing again", () => {
  const html = card([row({ txPending: true })]);
  assert.match(html, /Withdrawal pending · Check status/);
  assert.doesNotMatch(html, /Withdraw 5\.00 USDC/);
});

test("withdrawing is locked while a cancellation refunding the same token is pending", () => {
  const html = card([row({ locked: true })]);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Withdraw 5\.00 USDC<\/button>/);
  assert.match(html, /cancellation returning USDC is still pending/);
});

test("nothing is shown when the shed has nothing to return", () => {
  assert.equal(card([]), "");
});
