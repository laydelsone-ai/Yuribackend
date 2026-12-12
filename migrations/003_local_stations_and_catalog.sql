-- Additive migration: managed local stations and monotonic catalog revision.
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS catalog_revision BIGINT NOT NULL DEFAULT 0
  CHECK (catalog_revision >= 0);

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS catalog_revision BIGINT NOT NULL DEFAULT 0
  CHECK (catalog_revision >= 0);

ALTER TABLE inventory_movements
  DROP CONSTRAINT IF EXISTS inventory_movements_movement_type_check;
ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_movement_type_check
  CHECK (movement_type IN ('INITIAL','SALE','ADJUSTMENT','PHYSICAL_COUNT','REVERSAL'));

CREATE TABLE IF NOT EXISTS local_stations (
  id UUID PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'Estación local' CHECK (length(trim(label)) BETWEEN 1 AND 100),
  secret_hash CHAR(64) NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ,
  last_received_at TIMESTAMPTZ,
  stored_operation_count BIGINT NOT NULL DEFAULT 0 CHECK (stored_operation_count >= 0),
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE INDEX IF NOT EXISTS local_stations_business_status_idx
  ON local_stations (business_id, status, registered_at DESC);

CREATE TABLE IF NOT EXISTS catalog_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  catalog_revision BIGINT NOT NULL CHECK (catalog_revision > 0),
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('PRODUCT','CATEGORY')),
  entity_id UUID,
  operation TEXT NOT NULL CHECK (operation IN ('CREATE','UPDATE','DEACTIVATE','RENAME')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at_original TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, catalog_revision)
);
CREATE INDEX IF NOT EXISTS catalog_events_business_revision_idx
  ON catalog_events (business_id, catalog_revision DESC);
