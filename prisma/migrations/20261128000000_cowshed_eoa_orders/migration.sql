-- EOA support: orders owned by the EOA's CoW Shed proxy (ComposableCoW owner),
-- signed by the EOA (`account`) and settling to `receiver`.
ALTER TABLE "polyswap_orders"
  ADD COLUMN "owner_type" VARCHAR(16) NOT NULL DEFAULT 'safe',
  ADD COLUMN "account" VARCHAR(42),
  ADD COLUMN "receiver" VARCHAR(42),
  ADD COLUMN "poller_schedule_id" VARCHAR(66);

-- Existing rows are Safe orders: the Safe signs and receives.
UPDATE "polyswap_orders" SET "account" = "owner", "receiver" = "owner";

ALTER TABLE "polyswap_orders"
  ALTER COLUMN "account" SET NOT NULL,
  ALTER COLUMN "receiver" SET NOT NULL;

ALTER TABLE "polyswap_orders"
  ADD CONSTRAINT "valid_owner_type" CHECK ("owner_type" IN ('safe', 'cowshed'));

CREATE INDEX "idx_polyswap_orders_account" ON "polyswap_orders"("account");
