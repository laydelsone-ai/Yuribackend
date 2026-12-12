import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAfterSale, calculateAfterAdjustment, calculateAfterPhysicalCount, calculateInventoryMovementDelta, validateProductPricing } from '../src/lib/stock.js';
import { HttpError } from '../src/lib/errors.js';

function product(overrides = {}) {
  return { stock_units: 10, stock_subunits: 0, subunits_per_unit: 20, sale_mode: 'BOTH', ...overrides };
}

test('venta de 5 cajas y 30 cigarros sueltos normaliza el saldo a 3 cajas y 10 cigarros', () => {
  assert.deepEqual(calculateAfterSale(product(), 5, 30), { units: 3, subunits: 10 });
});

test('21 subunidades consumen una unidad completa y una subunidad del inventario conocido', () => {
  assert.deepEqual(calculateAfterSale(product(), 0, 21), { units: 8, subunits: 19 });
});

test('el movimiento refleja la diferencia normalizada del inventario tras vender unidades y subunidades', () => {
  assert.deepEqual(
    calculateInventoryMovementDelta({ units: 10, subunits: 0 }, { units: 3, subunits: 10 }),
    { unitDelta: -7, subunitDelta: 10 },
  );
});

test('los movimientos con rendimiento desconocido no inventan deltas de subunidades', () => {
  assert.deepEqual(
    calculateInventoryMovementDelta({ units: 2, subunits: null }, { units: 2, subunits: null }),
    { unitDelta: 0, subunitDelta: null },
  );
});

test('venta exacta de todo el inventario queda en cero', () => {
  assert.deepEqual(calculateAfterSale(product(), 10, 0), { units: 0, subunits: 0 });
});

test('rechaza vender más subunidades que las disponibles', () => {
  assert.throws(() => calculateAfterSale(product({ stock_units: 1, stock_subunits: 0 }), 0, 21), (error) => error instanceof HttpError && error.code === 'INSUFFICIENT_STOCK');
});

test('producto con equivalencia desconocida registra porciones sin inventar rendimiento', () => {
  assert.deepEqual(calculateAfterSale(product({ stock_units: 2, stock_subunits: null, subunits_per_unit: null }), 0, 50), { units: 2, subunits: null });
});


test('producto vendido solamente por vasos permite registrar porciones sin stock de recipientes', () => {
  assert.deepEqual(
    calculateAfterSale(product({ stock_units: 0, stock_subunits: null, subunits_per_unit: null, sale_mode: 'SUBUNIT' }), 0, 12),
    { units: 0, subunits: null },
  );
});

test('producto vendido solo por porciones con un recipiente registrado conserva ese recipiente sin inventar rendimiento', () => {
  assert.deepEqual(
    calculateAfterSale(product({ stock_units: 1, stock_subunits: null, subunits_per_unit: null, sale_mode: 'SUBUNIT' }), 0, 12),
    { units: 1, subunits: null },
  );
});

test('producto sin rendimiento conocido exige que quede un recipiente si se venden porciones', () => {
  assert.throws(() => calculateAfterSale(product({ stock_units: 1, stock_subunits: null, subunits_per_unit: null }), 1, 1), (error) => error instanceof HttpError && error.code === 'INSUFFICIENT_STOCK');
});

test('ajuste de 20 subunidades las convierte en una caja', () => {
  assert.deepEqual(calculateAfterAdjustment(product({ stock_units: 1, stock_subunits: 10 }), 0, 20), { units: 2, subunits: 10 });
});

test('ajuste que dejaría existencias negativas se rechaza', () => {
  assert.throws(() => calculateAfterAdjustment(product({ stock_units: 0, stock_subunits: 5 }), 0, -6), (error) => error instanceof HttpError && error.code === 'NEGATIVE_STOCK');
});

test('normaliza el ajuste de 7 paquetes desde 3 cajas y 5 paquetes', () => {
  assert.deepEqual(
    calculateAfterSale(product({ stock_units: 3, stock_subunits: 5 }), 0, 7),
    { units: 2, subunits: 18 },
  );
});

test('rechaza multiplicaciones de inventario que superan el entero seguro', () => {
  assert.throws(
    () => calculateAfterSale(product({ stock_units: 9_000_000_000_000, stock_subunits: 0, subunits_per_unit: 1_000_000 }), 0, 1),
    (error) => error instanceof HttpError && error.code === 'STOCK_TOO_LARGE',
  );
});

test('rechaza un ajuste cuyo resultado excede el entero seguro', () => {
  assert.throws(
    () => calculateAfterAdjustment(product({ stock_units: 9_000_000_000_000, stock_subunits: null, subunits_per_unit: null }), 1, null),
    (error) => error instanceof HttpError && error.code === 'STOCK_TOO_LARGE',
  );
});

test('validación de precios exige precio CUP para los formatos habilitados', () => {
  assert.throws(() => validateProductPricing({ saleMode: 'BOTH', unitPriceCup: 20, subunitPriceCup: null, subunitsPerUnit: 20, stockSubunits: 0, isCreate: true }), (error) => error instanceof HttpError && error.code === 'SUBUNIT_PRICE_REQUIRED');
});

test('validación de precios permite omitir transferencia', () => {
  assert.doesNotThrow(() => validateProductPricing({ saleMode: 'UNIT', unitPriceCup: 20, unitPriceTransfer: null, subunitPriceCup: null, subunitPriceTransfer: null, subunitsPerUnit: null, stockSubunits: null, isCreate: true }));
});


test('conteo físico de 3 cajas y 5 paquetes a 2 cajas y 18 paquetes produce el delta exacto', () => {
  assert.deepEqual(
    calculateAfterPhysicalCount(product({ stock_units: 3, stock_subunits: 5 }), 2, 18),
    { units: 2, subunits: 18, unitDelta: -1, subunitDelta: 13 },
  );
});

test('conteo físico acepta un saldo igual y aun así produce un evento auditable', () => {
  assert.deepEqual(
    calculateAfterPhysicalCount(product({ stock_units: 3, stock_subunits: 5 }), 3, 5),
    { units: 3, subunits: 5, unitDelta: 0, subunitDelta: 0 },
  );
});

test('conteo físico sin equivalencia no inventa subunidades', () => {
  assert.deepEqual(
    calculateAfterPhysicalCount(product({ stock_units: 4, stock_subunits: null, subunits_per_unit: null }), 7, null),
    { units: 7, subunits: null, unitDelta: 3, subunitDelta: null },
  );
});

test('conteo físico rechaza subunidades fuera del formato normalizado', () => {
  assert.throws(
    () => calculateAfterPhysicalCount(product({ stock_units: 3, stock_subunits: 5 }), 2, 20),
    (error) => error instanceof HttpError && error.code === 'INVALID_PHYSICAL_COUNT',
  );
});
