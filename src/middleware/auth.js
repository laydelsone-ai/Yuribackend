import { pool } from '../db.js';
import { hashToken } from '../lib/security.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export async function optionalAuth(req, _res, next) {
  try {
    const header = req.get('authorization') || '';
    // Motivo del rechazo, solo para el registro de acceso (nunca se envía al cliente ni incluye el token).
    req.authFailure = 'no_authorization_header';
    if (!header.startsWith('Bearer ')) return next();
    const token = header.slice(7).trim();
    if (!token || token.length > 256) { req.authFailure = 'malformed_token'; return next(); }
    const result = await pool.query(
      `SELECT s.id AS session_id, u.id AS user_id, u.business_id, u.display_name, u.identifier,
              u.role, u.active AS user_active, b.name AS business_name, b.slug AS business_slug,
              b.time_zone AS business_time_zone, b.active AS business_active
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN businesses b ON b.id = u.business_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [hashToken(token)],
    );
    if (result.rowCount !== 1) { req.authFailure = 'session_not_found_expired_or_revoked'; return next(); }
    const row = result.rows[0];
    if (!row.user_active || !row.business_active) { req.authFailure = 'user_or_business_inactive'; return next(); }
    req.authFailure = null;
    req.auth = {
      sessionId: row.session_id,
      userId: row.user_id,
      businessId: row.business_id,
      displayName: row.display_name,
      identifier: row.identifier,
      role: row.role,
      businessName: row.business_name,
      businessSlug: row.business_slug,
      businessTimeZone: row.business_time_zone,
      tokenHash: hashToken(token),
      accessToken: token,
    };
    // Last-use is informational; it must not block the request if it races with revocation.
    pool.query('UPDATE auth_sessions SET last_used_at = now() WHERE id = $1', [row.session_id]).catch(() => {});
    next();
  } catch (error) { next(error); }
}

const AUTH_REASONS = {
  no_authorization_header: 'la petición llegó sin token',
  malformed_token: 'el token tiene un formato no válido',
  session_not_found_expired_or_revoked: 'el servidor no tiene esa sesión (caducó, se cerró o la base de datos cambió)',
  user_or_business_inactive: 'la cuenta o la cafetería está inactiva',
};

function authError(req) {
  const why = AUTH_REASONS[req.authFailure];
  return unauthorized(why ? `La sesión no es válida: ${why}.` : undefined);
}

export function requireAuth(req, _res, next) {
  if (!req.auth) return next(authError(req));
  next();
}

export function requireRoles(...roles) {
  return (req, _res, next) => {
    if (!req.auth) return next(authError(req));
    if (!roles.includes(req.auth.role)) return next(forbidden());
    next();
  };
}
