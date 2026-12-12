-- Additive migration: keeps all existing production data and tables intact.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS inventory_revision BIGINT NOT NULL DEFAULT 0
  CHECK (inventory_revision >= 0);

ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS operation_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS inventory_movements_operation_unique
  ON inventory_movements (business_id, operation_id)
  WHERE operation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS inventory_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  operation_id UUID NOT NULL,
  operation_hash CHAR(64) NOT NULL,
  product_id UUID NOT NULL REFERENCES products(id),
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  device_id TEXT NOT NULL CHECK (length(device_id) BETWEEN 1 AND 128),
  operation_type TEXT NOT NULL CHECK (operation_type IN ('STOCK_ADJUSTMENT','PHYSICAL_COUNT','INITIAL_STOCK')),
  payload JSONB NOT NULL,
  base_inventory_revision BIGINT,
  accepted_inventory_revision BIGINT,
  local_sequence BIGINT NOT NULL DEFAULT 0 CHECK (local_sequence >= 0),
  occurred_at_original TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED','NEEDS_REVIEW')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, operation_id)
);
CREATE INDEX IF NOT EXISTS inventory_operations_product_idx
  ON inventory_operations (business_id, product_id, received_at DESC);
CREATE INDEX IF NOT EXISTS inventory_operations_pending_review_idx
  ON inventory_operations (business_id, status, received_at DESC);
