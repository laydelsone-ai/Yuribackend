import { Router } from 'express';
import crypto from 'node:crypto';
import { withTransaction } from '../db.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { safeString, assertSafeInteger, assertUuid, parseIsoOffset } from '../lib/security.js';
import { calculateAfterAdjustment, calculateAfterPhysicalCount } from '../lib/stock.js';
import { insertAudit } from '../lib/business.js';
import { productDto } from './product-shared.js';

const router = Router();

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

router.post('/adjustments', requireAuth, requireRoles('OWNER'), async (req, res) => {
  const operationId = req.body?.operationId == null ? crypto.randomUUID() : assertUuid(req.body.operationId, 'operationId');
  const productId = assertUuid(req.body?.productId, 'producto');
  const operationType = String(req.body?.operationType || 'STOCK_ADJUSTMENT');
  if (!['STOCK_ADJUSTMENT', 'PHYSICAL_COUNT', 'INITIAL_STOCK'].includes(operationType)) {
    throw new HttpError(422, 'INVALID_OPERATION_TYPE', 'El tipo de movimiento de inventario no es válido.');
  }
  let unitDelta = assertSafeInteger(Number(req.body?.unitDelta ?? 0), 'unitDelta', { min: -9_000_000_000_000, max: 9_000_000_000_000 });
  let subunitDelta = req.body?.subunitDelta;
  if (subunitDelta !== null && subunitDelta !== undefined) {
    subunitDelta = assertSafeInteger(Number(subunitDelta), 'subunitDelta', { min: -9_000_000_000_000, max: 9_000_000_000_000 });
  } else subunitDelta = null;
  let countedUnits = null;
  let countedSubunits = null;
  if (operationType === 'PHYSICAL_COUNT' || operationType === 'INITIAL_STOCK') {
    countedUnits = assertSafeInteger(Number(req.body?.countedUnits), 'countedUnits', { min: 0, max: 9_000_000_000_000 });
    if (req.body?.countedSubunits !== null && req.body?.countedSubunits !== undefined) {
      countedSubunits = assertSafeInteger(Number(req.body.countedSubunits), 'countedSubunits', { min: 0, max: 9_000_000_000_000 });
    }
  }
  const reason = safeString(req.body?.reason, 'reason', { min: 3, max: 500, allowEmpty: false });
  const deviceId = safeString(req.body?.deviceId || 'legacy-api-device', 'deviceId', { min: 1, max: 128, allowEmpty: false });
  const occurredAt = req.body?.occurredAt == null ? new Date().toISOString() : String(req.body.occurredAt);
  parseIsoOffset(occurredAt, 'occurredAt');
  const localSequence = req.body?.localSequence == null
    ? 0
    : assertSafeInteger(req.body.localSequence, 'localSequence', { min: 0, max: Number.MAX_SAFE_INTEGER });
  const baseInventoryRevision = req.body?.baseInventoryRevision == null
    ? null
    : assertSafeInteger(req.body.baseInventoryRevision, 'baseInventoryRevision', { min: 0, max: Number.MAX_SAFE_INTEGER });
  const baseCatalogRevision = req.body?.baseCatalogRevision == null
    ? null
    : assertSafeInteger(req.body.baseCatalogRevision, 'baseCatalogRevision', { min: 0, max: Number.MAX_SAFE_INTEGER });
  const basePriceVersion = req.body?.basePriceVersion == null
    ? null
    : safeString(req.body.basePriceVersion, 'basePriceVersion', { min: 1, max: 100, allowEmpty: false });
  if (operationType === 'STOCK_ADJUSTMENT' && unitDelta === 0 && (subunitDelta == null || subunitDelta === 0)) {
    throw new HttpError(422, 'EMPTY_ADJUSTMENT', 'El ajuste debe modificar alguna cantidad.');
  }

  const payload = {
    productId, unitDelta, subunitDelta, reason, deviceId, occurredAt, localSequence,
    baseInventoryRevision, baseCatalogRevision, basePriceVersion, operationType, countedUnits, countedSubunits,
  };
  const operationHash = crypto.createHash('sha256').update(stableStringify({ actorId: req.auth.userId, ...payload })).digest('hex');
  const outcome = await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [req.auth.businessId, operationId]);
    const duplicate = await client.query(
      'SELECT operation_hash,status FROM inventory_operations WHERE business_id=$1 AND operation_id=$2',
      [req.auth.businessId, operationId],
    );
    if (duplicate.rowCount) {
      if (duplicate.rows[0].operation_hash !== operationHash) {
        throw new HttpError(409, 'OPERATION_ID_REUSED', 'El identificador de esta operación ya se utilizó con datos diferentes.');
      }
      const existingProduct = await client.query(
        'SELECT * FROM products WHERE id=$1 AND business_id=$2', [productId, req.auth.businessId],
      );
      if (!existingProduct.rowCount) throw notFound('No se encontró el producto asociado a la operación.');
      return { row: existingProduct.rows[0], duplicate: true, needsReview: duplicate.rows[0].status === 'NEEDS_REVIEW' };
    }

    const found = await client.query(
      'SELECT * FROM products WHERE id=$1 AND business_id=$2 AND active=TRUE FOR UPDATE',
      [productId, req.auth.businessId],
    );
    if (!found.rowCount) throw notFound('No se encontró el producto activo.');
    const product = found.rows[0];
    const currentRevision = Number(product.inventory_revision || 0);
    const currentCatalogRevision = Number(product.catalog_revision || 0);
    const catalogVersionChanged = (basePriceVersion != null && basePriceVersion !== String(product.price_version)) ||
      (baseCatalogRevision != null && baseCatalogRevision !== currentCatalogRevision);
    if ((baseInventoryRevision != null && baseInventoryRevision !== currentRevision) || catalogVersionChanged) {
      await client.query(
        `INSERT INTO inventory_operations
          (business_id,operation_id,operation_hash,product_id,actor_id,device_id,operation_type,payload,
           base_inventory_revision,local_sequence,occurred_at_original,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,'NEEDS_REVIEW')`,
        [req.auth.businessId, operationId, operationHash, productId, req.auth.userId, deviceId,
          operationType, JSON.stringify(payload), baseInventoryRevision, localSequence, occurredAt],
      );
      return { row: product, duplicate: false, needsReview: true, expectedRevision: currentRevision, catalogVersionChanged, expectedCatalogRevision: currentCatalogRevision };
    }

    let next;
    if (operationType === 'PHYSICAL_COUNT' || operationType === 'INITIAL_STOCK') {
      const counted = calculateAfterPhysicalCount(product, countedUnits, countedSubunits);
      unitDelta = counted.unitDelta;
      subunitDelta = counted.subunitDelta;
      next = { units: counted.units, subunits: counted.subunits };
    } else {
      next = calculateAfterAdjustment(product, unitDelta, subunitDelta);
    }
    const updated = await client.query(
      `UPDATE products SET stock_units=$3,stock_subunits=$4,inventory_revision=inventory_revision+1,
       updated_at=now(),updated_by=$5 WHERE id=$1 AND business_id=$2 RETURNING *`,
      [product.id, req.auth.businessId, next.units, next.subunits, req.auth.userId],
    );
    const acceptedRevision = Number(updated.rows[0].inventory_revision);
    const movementType = operationType === 'PHYSICAL_COUNT' ? 'PHYSICAL_COUNT' : 'ADJUSTMENT';
    await client.query(
      `INSERT INTO inventory_movements
        (business_id,product_id,movement_type,unit_delta,subunit_delta,previous_units,previous_subunits,
         new_units,new_subunits,actor_id,reason,operation_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [req.auth.businessId, product.id, movementType, unitDelta, subunitDelta, product.stock_units, product.stock_subunits,
        next.units, next.subunits, req.auth.userId, reason, operationId],
    );
    await client.query(
      `INSERT INTO inventory_operations
        (business_id,operation_id,operation_hash,product_id,actor_id,device_id,operation_type,payload,
         base_inventory_revision,accepted_inventory_revision,local_sequence,occurred_at_original,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,'ACCEPTED')`,
      [req.auth.businessId, operationId, operationHash, productId, req.auth.userId, deviceId, operationType,
        JSON.stringify({ ...payload, unitDelta, subunitDelta }), baseInventoryRevision, acceptedRevision, localSequence, occurredAt],
    );
    await insertAudit(client, {
      businessId: req.auth.businessId, actorId: req.auth.userId,
      action: operationType === 'PHYSICAL_COUNT' ? 'PHYSICAL_COUNT_ACCEPTED' : 'INVENTORY_ADJUSTED',
      entityType: 'product', entityId: product.id,
      metadata: { operationId, operationType, unitDelta, subunitDelta, countedUnits, countedSubunits,
        previousUnits: product.stock_units, previousSubunits: product.stock_subunits,
        newUnits: next.units, newSubunits: next.subunits, inventoryRevision: acceptedRevision,
        deviceId, occurredAt, reason },
    });
    return { row: updated.rows[0], duplicate: false, needsReview: false };
  });

  if (outcome.needsReview) {
    return res.status(409).json({
      data: { operationId, status: 'NEEDS_REVIEW', expectedInventoryRevision: outcome.expectedRevision ?? null,
        catalogVersionChanged: outcome.catalogVersionChanged === true, expectedCatalogRevision: outcome.expectedCatalogRevision ?? null, currentProduct: productDto(outcome.row, req) },
      message: 'El inventario o el formato del producto cambió desde la revisión utilizada. La operación quedó conservada para revisión y no se aplicó automáticamente.',
      code: 'INVENTORY_REVISION_CONFLICT',
    });
  }
  res.json({
    data: { ...productDto(outcome.row, req), operationId, duplicate: outcome.duplicate },
    message: outcome.duplicate ? 'Esta operación ya estaba confirmada.' : 'Existencias actualizadas.',
  });
});

export default router;
