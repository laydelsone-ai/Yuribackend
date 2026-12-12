-- Stable offline create idempotency. Additive and safe for existing production rows.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS client_operation_id UUID,
  ADD COLUMN IF NOT EXISTS client_operation_hash CHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS products_business_client_operation_unique
  ON products (business_id, client_operation_id)
  WHERE client_operation_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'products_client_operation_hash_pair_check'
      AND conrelid = 'products'::regclass
  ) THEN
    ALTER TABLE products
      ADD CONSTRAINT products_client_operation_hash_pair_check
      CHECK ((client_operation_id IS NULL AND client_operation_hash IS NULL) OR
             (client_operation_id IS NOT NULL AND client_operation_hash IS NOT NULL))
      NOT VALID;
  END IF;
END $$;

ALTER TABLE catalog_events
  ADD COLUMN IF NOT EXISTS operation_id UUID,
  ADD COLUMN IF NOT EXISTS operation_hash CHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS catalog_events_business_operation_unique
  ON catalog_events (business_id, operation_id)
  WHERE operation_id IS NOT NULL;
