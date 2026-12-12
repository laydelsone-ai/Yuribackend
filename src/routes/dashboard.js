import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { parseIsoOffset } from '../lib/security.js';
import { HttpError } from '../lib/errors.js';

const router = Router();

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

function exactSafeInteger(value, field) {
  const raw = String(value ?? '0');
  if (!/^-?\d+$/.test(raw)) throw new HttpError(500, 'INVALID_AGGREGATE', `El agregado ${field} no es un entero válido.`);
  const integer = BigInt(raw);
  if (integer > MAX_SAFE_BIGINT || integer < MIN_SAFE_BIGINT) {
    throw new HttpError(422, 'AGGREGATE_OUT_OF_RANGE', `El agregado ${field} supera el rango entero seguro; no se devolverá un valor redondeado.`);
  }
  return Number(integer);
}

function nullableExactSafeInteger(value, field) {
  if (value === null || value === undefined) return null;
  const raw = String(value);
  if (!/^-?\d+$/.test(raw)) throw new HttpError(500, 'INVALID_AGGREGATE', `El agregado ${field} no es un entero válido.`);
  const integer = BigInt(raw);
  if (integer > MAX_SAFE_BIGINT || integer < MIN_SAFE_BIGINT) return null;
  return Number(integer);
}

router.get('/', requireAuth, requireRoles('OWNER'), async (req, res) => {
  const businessResult = await pool.query('SELECT time_zone FROM businesses WHERE id=$1 AND active=TRUE', [req.auth.businessId]);
  if (!businessResult.rowCount) throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'No se encontró la cafetería.');
  const zone = businessResult.rows[0].time_zone;
  let from = req.query.from ? parseIsoOffset(String(req.query.from), 'from') : null;
  let to = req.query.to ? parseIsoOffset(String(req.query.to), 'to') : null;
  if (from && to && from >= to) throw new HttpError(422, 'INVALID_DATE_RANGE', 'La fecha inicial debe ser anterior a la fecha final.');
  const salesResult = await pool.query(
    `WITH bounds AS (
       SELECT COALESCE($2::timestamptz, date_trunc('day', now() AT TIME ZONE $4) AT TIME ZONE $4) AS start_at,
              COALESCE($3::timestamptz, (date_trunc('day', now() AT TIME ZONE $4) + interval '1 day') AT TIME ZONE $4) AS end_at
     )
     SELECT COALESCE(SUM(s.total_cup) FILTER (WHERE s.payment_method='CASH_CUP' AND s.status='ACCEPTED'),0)::numeric AS cash_cup,
            COALESCE(SUM(s.total_cup) FILTER (WHERE s.payment_method='TRANSFER_CUP' AND s.status='ACCEPTED'),0)::numeric AS transfer_cup,
            COUNT(*) FILTER (WHERE s.status='ACCEPTED')::numeric AS sale_count
     FROM bounds x LEFT JOIN sales s ON s.business_id=$1 AND s.sold_at >= x.start_at AND s.sold_at < x.end_at`,
    [req.auth.businessId, from, to, zone],
  );
  const productSalesResult = await pool.query(
    `WITH bounds AS (
       SELECT COALESCE($2::timestamptz, date_trunc('day', now() AT TIME ZONE $4) AT TIME ZONE $4) AS start_at,
              COALESCE($3::timestamptz, (date_trunc('day', now() AT TIME ZONE $4) + interval '1 day') AT TIME ZONE $4) AS end_at
     )
     SELECT si.product_id::text AS product_id,
            si.product_name_snapshot AS product_name,
            si.unit_name_snapshot AS unit_name,
            si.subunit_name_snapshot AS subunit_name,
            COALESCE(SUM(si.unit_quantity::numeric),0)::numeric AS unit_quantity,
            COALESCE(SUM(si.subunit_quantity::numeric),0)::numeric AS subunit_quantity,
            COALESCE(SUM(si.total_cup),0)::numeric AS total_cup,
            COALESCE(SUM(si.total_cup) FILTER (WHERE s.payment_method='CASH_CUP'),0)::numeric AS cash_cup,
            COALESCE(SUM(si.total_cup) FILTER (WHERE s.payment_method='TRANSFER_CUP'),0)::numeric AS transfer_cup
     FROM bounds x
     JOIN sales s ON s.business_id=$1 AND s.sold_at >= x.start_at AND s.sold_at < x.end_at AND s.status='ACCEPTED'
     JOIN sale_items si ON si.sale_id=s.id AND si.business_id=s.business_id
     GROUP BY si.product_id, si.product_name_snapshot, si.unit_name_snapshot, si.subunit_name_snapshot
     ORDER BY SUM(si.total_cup) DESC, si.product_name_snapshot ASC`,
    [req.auth.businessId, from, to, zone],
  );
  const workerSalesResult = await pool.query(
    `WITH bounds AS (
       SELECT COALESCE($2::timestamptz, date_trunc('day', now() AT TIME ZONE $4) AT TIME ZONE $4) AS start_at,
              COALESCE($3::timestamptz, (date_trunc('day', now() AT TIME ZONE $4) + interval '1 day') AT TIME ZONE $4) AS end_at
     ), worker_money AS (
       SELECT s.worker_id, s.worker_name_snapshot AS worker_name,
              COUNT(*)::numeric AS sale_count,
              COALESCE(SUM(s.total_cup) FILTER (WHERE s.payment_method='CASH_CUP'),0)::numeric AS cash_cup,
              COALESCE(SUM(s.total_cup) FILTER (WHERE s.payment_method='TRANSFER_CUP'),0)::numeric AS transfer_cup,
              COALESCE(SUM(s.total_cup),0)::numeric AS total_cup
       FROM bounds x JOIN sales s ON s.business_id=$1 AND s.sold_at >= x.start_at AND s.sold_at < x.end_at AND s.status='ACCEPTED'
       GROUP BY s.worker_id, s.worker_name_snapshot
     ), worker_quantities AS (
       SELECT s.worker_id,
              COALESCE(SUM(si.unit_quantity::numeric),0)::numeric AS unit_quantity,
              COALESCE(SUM(si.subunit_quantity::numeric),0)::numeric AS subunit_quantity
       FROM bounds x JOIN sales s ON s.business_id=$1 AND s.sold_at >= x.start_at AND s.sold_at < x.end_at AND s.status='ACCEPTED'
       LEFT JOIN sale_items si ON si.sale_id=s.id AND si.business_id=s.business_id
       GROUP BY s.worker_id
     )
     SELECT m.worker_id::text AS worker_id, m.worker_name, m.sale_count, m.cash_cup, m.transfer_cup, m.total_cup,
            COALESCE(q.unit_quantity,0)::numeric AS unit_quantity,
            COALESCE(q.subunit_quantity,0)::numeric AS subunit_quantity
     FROM worker_money m LEFT JOIN worker_quantities q ON q.worker_id=m.worker_id
     ORDER BY m.total_cup DESC, m.worker_name ASC`,
    [req.auth.businessId, from, to, zone],
  );
  const stockResult = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE NOT (p.sale_mode='SUBUNIT' AND p.subunits_per_unit IS NULL AND p.stock_units=0) AND CASE WHEN p.subunits_per_unit IS NOT NULL AND p.sale_mode IN ('SUBUNIT','BOTH') THEN (p.stock_units::numeric*p.subunits_per_unit::numeric + COALESCE(p.stock_subunits,0)::numeric) <= p.minimum_stock::numeric*p.subunits_per_unit::numeric ELSE p.stock_units <= p.minimum_stock END)::numeric AS low_stock_count,
      COALESCE(bool_and(
        CASE WHEN p.sale_mode='SUBUNIT' AND p.subunits_per_unit IS NULL AND p.stock_units=0 THEN TRUE
        WHEN p.sale_mode IN ('SUBUNIT','BOTH') THEN
          (p.subunits_per_unit IS NOT NULL AND p.stock_subunits IS NOT NULL AND p.subunit_price_cup IS NOT NULL AND
           (p.sale_mode='SUBUNIT' OR p.unit_price_cup IS NOT NULL))
        ELSE p.unit_price_cup IS NOT NULL END
      ), TRUE) AS exact_cash,
      COALESCE(bool_and(
        CASE WHEN p.sale_mode='SUBUNIT' AND p.subunits_per_unit IS NULL AND p.stock_units=0 THEN TRUE
        WHEN p.sale_mode IN ('SUBUNIT','BOTH') THEN
          (p.subunits_per_unit IS NOT NULL AND p.stock_subunits IS NOT NULL AND p.subunit_price_transfer IS NOT NULL AND
           (p.sale_mode='SUBUNIT' OR p.unit_price_transfer IS NOT NULL))
        ELSE p.unit_price_transfer IS NOT NULL END
      ), TRUE) AS exact_transfer,
      COALESCE(SUM(CASE WHEN p.sale_mode='SUBUNIT' AND p.subunits_per_unit IS NULL AND p.stock_units=0 THEN 0
                        WHEN p.sale_mode='UNIT' THEN p.stock_units::numeric*p.unit_price_cup::numeric
                        WHEN p.sale_mode='SUBUNIT' THEN (p.stock_units::numeric*p.subunits_per_unit::numeric + p.stock_subunits::numeric)*p.subunit_price_cup::numeric
                        ELSE p.stock_units::numeric*p.unit_price_cup::numeric + p.stock_subunits::numeric*p.subunit_price_cup::numeric END),0)::numeric AS value_cash,
      COALESCE(SUM(CASE WHEN p.sale_mode='SUBUNIT' AND p.subunits_per_unit IS NULL AND p.stock_units=0 THEN 0
                        WHEN p.sale_mode='UNIT' THEN p.stock_units::numeric*p.unit_price_transfer::numeric
                        WHEN p.sale_mode='SUBUNIT' THEN (p.stock_units::numeric*p.subunits_per_unit::numeric + p.stock_subunits::numeric)*p.subunit_price_transfer::numeric
                        ELSE p.stock_units::numeric*p.unit_price_transfer::numeric + p.stock_subunits::numeric*p.subunit_price_transfer::numeric END),0)::numeric AS value_transfer
     FROM products p WHERE p.business_id=$1 AND p.active=TRUE`, [req.auth.businessId],
  );
  const stock = stockResult.rows[0];
  // With unknown yield, it is not possible to value the remaining subunits inside containers exactly.
  const unknownYield = await pool.query(
    `SELECT EXISTS(SELECT 1 FROM products p WHERE p.business_id=$1 AND p.active=TRUE AND p.sale_mode IN ('SUBUNIT','BOTH') AND p.subunits_per_unit IS NULL AND NOT (p.sale_mode='SUBUNIT' AND p.stock_units=0)) AS has_unknown_yield`,
    [req.auth.businessId],
  );
  res.json({ data: {
    cashCup: exactSafeInteger(salesResult.rows[0].cash_cup, 'cashCup'),
    transferCup: exactSafeInteger(salesResult.rows[0].transfer_cup, 'transferCup'),
    saleCount: exactSafeInteger(salesResult.rows[0].sale_count, 'saleCount'),
    productSales: productSalesResult.rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      unitName: row.unit_name,
      subunitName: row.subunit_name,
      unitQuantity: exactSafeInteger(row.unit_quantity, 'productSales.unitQuantity'),
      subunitQuantity: exactSafeInteger(row.subunit_quantity, 'productSales.subunitQuantity'),
      totalCup: exactSafeInteger(row.total_cup, 'productSales.totalCup'),
      cashCup: exactSafeInteger(row.cash_cup, 'productSales.cashCup'),
      transferCup: exactSafeInteger(row.transfer_cup, 'productSales.transferCup'),
    })),
    workerSales: workerSalesResult.rows.map((row) => ({
      workerId: row.worker_id,
      workerName: row.worker_name,
      saleCount: exactSafeInteger(row.sale_count, 'workerSales.saleCount'),
      cashCup: exactSafeInteger(row.cash_cup, 'productSales.cashCup'),
      transferCup: exactSafeInteger(row.transfer_cup, 'productSales.transferCup'),
      totalCup: exactSafeInteger(row.total_cup, 'productSales.totalCup'),
      unitQuantity: exactSafeInteger(row.unit_quantity, 'productSales.unitQuantity'),
      subunitQuantity: exactSafeInteger(row.subunit_quantity, 'productSales.subunitQuantity'),
    })),
    lowStockCount: exactSafeInteger(stock.low_stock_count, 'lowStockCount'),
    totalInventoryValueCash: stock.exact_cash && !unknownYield.rows[0].has_unknown_yield ? nullableExactSafeInteger(stock.value_cash, 'totalInventoryValueCash') : null,
    totalInventoryValueTransfer: stock.exact_transfer && !unknownYield.rows[0].has_unknown_yield ? nullableExactSafeInteger(stock.value_transfer, 'totalInventoryValueTransfer') : null,
  }, message: 'Estadísticas cargadas.' });
});

export default router;
