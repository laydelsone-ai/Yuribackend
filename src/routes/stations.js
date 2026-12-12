import { Router } from 'express';
import crypto from 'node:crypto';
import { pool, withTransaction } from '../db.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError, notFound, conflict } from '../lib/errors.js';
import { safeString, assertUuid, assertSafeInteger } from '../lib/security.js';
import { insertAudit } from '../lib/business.js';

const router = Router();

function stationSecretHash(secret) {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

function constantTimeHexEquals(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== 64 || right.length !== 64) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function stationDto(row) {
  return {
    id: row.id,
    label: row.label,
    status: row.status,
    registeredAt: row.registered_at,
    lastSeenAt: row.last_seen_at,
    lastReceivedAt: row.last_received_at,
    storedOperationCount: Number(row.stored_operation_count || 0),
    revokedAt: row.revoked_at,
  };
}

router.post('/', requireAuth, requireRoles('OWNER'), async (req, res) => {
  const stationId = assertUuid(req.body?.stationId, 'stationId');
  const secret = safeString(req.body?.secret, 'secret', { min: 32, max: 128, allowEmpty: false });
  const label = req.body?.label == null
    ? 'Estación local'
    : safeString(req.body.label, 'label', { min: 1, max: 100, allowEmpty: false });
  const secretHash = stationSecretHash(secret);

  const row = await withTransaction(async (client) => {
    const existing = await client.query(
      'SELECT * FROM local_stations WHERE id=$1 AND business_id=$2 FOR UPDATE',
      [stationId, req.auth.businessId],
    );
    if (existing.rowCount) {
      const current = existing.rows[0];
      if (!constantTimeHexEquals(current.secret_hash, secretHash)) {
        throw conflict('STATION_ID_REUSED', 'Esta identidad de estación ya fue registrada con otra clave. Genera una identidad nueva.');
      }
      if (current.status === 'REVOKED') throw conflict('STATION_REVOKED', 'Esta estación ya fue revocada. Genera una estación nueva.');
      const updated = await client.query(
        'UPDATE local_stations SET label=$3,updated_at=now() WHERE id=$1 AND business_id=$2 RETURNING *',
        [stationId, req.auth.businessId, label],
      );
      return updated.rows[0];
    }
    const created = await client.query(
      `INSERT INTO local_stations (id,business_id,label,secret_hash,status,created_by)
       VALUES ($1,$2,$3,$4,'ACTIVE',$5) RETURNING *`,
      [stationId, req.auth.businessId, label, secretHash, req.auth.userId],
    );
    await insertAudit(client, {
      businessId: req.auth.businessId, actorId: req.auth.userId,
      action: 'LOCAL_STATION_REGISTERED', entityType: 'local_station', entityId: stationId,
      metadata: { label },
    });
    return created.rows[0];
  });
  res.status(201).json({ data: stationDto(row), message: 'Estación local registrada y autorizada.' });
});

router.get('/', requireAuth, requireRoles('OWNER'), async (req, res) => {
  const result = await pool.query(
    `SELECT * FROM local_stations WHERE business_id=$1 ORDER BY registered_at DESC LIMIT 100`,
    [req.auth.businessId],
  );
  res.json({ data: result.rows.map(stationDto), message: 'Estaciones locales cargadas.' });
});

router.post('/:id/revoke', requireAuth, requireRoles('OWNER'), async (req, res) => {
  const stationId = assertUuid(req.params.id, 'stationId');
  const row = await withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE local_stations SET status='REVOKED',revoked_at=COALESCE(revoked_at,now()),updated_at=now()
       WHERE id=$1 AND business_id=$2 RETURNING *`,
      [stationId, req.auth.businessId],
    );
    if (!result.rowCount) throw notFound('No se encontró esta estación en la cafetería.');
    await insertAudit(client, {
      businessId: req.auth.businessId, actorId: req.auth.userId,
      action: 'LOCAL_STATION_REVOKED', entityType: 'local_station', entityId: stationId,
      metadata: { label: result.rows[0].label },
    });
    return result.rows[0];
  });
  res.json({ data: stationDto(row), message: 'Estación revocada. Ya no puede autenticarse con el servidor.' });
});

// Local stations have no user account or OWNER/WORKER token. A station-specific secret
// authenticates only this heartbeat and can never authorize catalog, sales or stock writes.
router.post('/:id/heartbeat', async (req, res) => {
  const stationId = assertUuid(req.params.id, 'stationId');
  const secret = safeString(req.get('x-station-secret'), 'stationSecret', { min: 32, max: 128, allowEmpty: false });
  const expected = stationSecretHash(secret);
  const found = await pool.query('SELECT * FROM local_stations WHERE id=$1', [stationId]);
  if (!found.rowCount || found.rows[0].status !== 'ACTIVE' || !constantTimeHexEquals(found.rows[0].secret_hash, expected)) {
    throw new HttpError(401, 'STATION_UNAUTHORIZED', 'La estación no está autorizada o fue revocada.');
  }
  const storedOperationCount = req.body?.storedOperationCount == null
    ? null
    : assertSafeInteger(req.body.storedOperationCount, 'storedOperationCount', { min: 0, max: Number.MAX_SAFE_INTEGER });
  const updated = await pool.query(
    `UPDATE local_stations
       SET last_seen_at=now(),
           last_received_at=CASE WHEN $2::bigint IS NOT NULL AND $2::bigint > stored_operation_count THEN now() ELSE last_received_at END,
           stored_operation_count=CASE WHEN $2::bigint IS NOT NULL THEN GREATEST(stored_operation_count,$2::bigint) ELSE stored_operation_count END,
           updated_at=now()
     WHERE id=$1 AND status='ACTIVE' RETURNING *`, [stationId, storedOperationCount],
  );
  if (!updated.rowCount) throw new HttpError(401, 'STATION_UNAUTHORIZED', 'La estación no está autorizada o fue revocada.');
  res.json({ data: stationDto(updated.rows[0]), message: 'Estación autorizada.' });
});

export default router;
