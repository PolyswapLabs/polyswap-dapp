/**
 * How long a draft order may wait for its creation transaction. Past it, the listener's draft
 * janitor deletes the draft and the frontend stops tracking any transaction it saved for the
 * order: a creation confirmed later is not linked to its draft or its Polymarket sentinel.
 * Covers a Safe's co-signers and a stuck wallet transaction.
 */
export const DRAFT_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/** A draft this young is typically being signed right now: the dashboard polls it quickly. */
export const FRESH_DRAFT_MS = 10 * 60 * 1000;
