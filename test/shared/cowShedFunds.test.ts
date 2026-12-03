import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "viem";
import { reservedInShed, withdrawableFromShed, type ShedOrderFunding } from "@/shared/cowShed";

const USDC: Address = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
const WETH: Address = "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619";
const NOW = 1_000_000;

const order = (overrides: Partial<ShedOrderFunding> = {}): ShedOrderFunding => ({
  sellToken: USDC,
  sellAmount: 100n,
  authorised: true,
  funded: true,
  filled: 0n,
  validTo: NOW + 3600,
  ...overrides,
});

test("only funded, unfilled, live orders of the token keep their funds in the shed", () => {
  const orders = [
    order(), // live and funded: reserved
    order({ funded: false }), // not pulled yet: nothing in the shed
    order({ filled: 100n }), // settled: its funds were spent
    order({ authorised: false }), // removed: its funds are free
    order({ validTo: NOW }), // expired: can no longer settle
    order({ sellToken: WETH }), // another token
  ];
  assert.equal(reservedInShed(orders, USDC, NOW), 100n);
  // Token addresses compare case-insensitively.
  assert.equal(reservedInShed(orders, USDC.toLowerCase() as Address, NOW), 100n);
});

test("a live order whose funding can't be read yet is counted, so a withdrawal can't take it", () => {
  assert.equal(reservedInShed([order({ funded: null, filled: null })], USDC, NOW), 100n);
});

test("only the balance beyond what live orders need is withdrawable", () => {
  // Funds pulled for a removed order (100) next to a live order's reservation (100).
  assert.equal(withdrawableFromShed(200n, 100n), 100n);
  assert.equal(withdrawableFromShed(100n, 100n), 0n);
  // Never negative, even if an order's funds already left.
  assert.equal(withdrawableFromShed(50n, 100n), 0n);
});

test("cancelling returns the order's own funds and stranded ones, never another live order's", async () => {
  const { shedWithdrawable } = await import("@/hooks/useDashboardFunds");
  const snapshot = {
    // 100 pulled for "cancelled", 100 for "live", 50 stranded from an old removed order.
    balances: new Map([[USDC.toLowerCase(), 250n]]),
    orders: new Map([
      ["cancelled", order()],
      ["live", order()],
      ["old", order({ authorised: false })],
    ]),
    at: NOW,
  };
  assert.equal(shedWithdrawable(snapshot, USDC), 50n);
  assert.equal(shedWithdrawable(snapshot, USDC, "cancelled"), 150n);
});
