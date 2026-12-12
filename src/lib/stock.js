import { HttpError } from './errors.js';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_STOCK_UNITS = 9_000_000_000_000n;

function safeBigInt(value, code, message) {
  if (value === null || value === undefined || value === '') throw new HttpError(422, code, message);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new HttpError(422, code, message);
  return BigInt(number);
}

function fromSafeBigInt(value, code, message) {
  if (value > MAX_SAFE || value < MIN_SAFE) throw new HttpError(422, code, message);
  return Number(value);
}

export function calculateAfterSale(product, unitQuantity, subunitQuantity) {
  const units = safeBigInt(unitQuantity, 'INVALID_QUANTITY', 'Las cantidades de la venta no son válidas.');
  const subunits = safeBigInt(subunitQuantity, 'INVALID_QUANTITY', 'Las cantidades de la venta no son válidas.');
  if (units < 0n || subunits < 0n || (units === 0n && subunits === 0n)) {
    throw new HttpError(422, 'INVALID_QUANTITY', 'Las cantidades de la venta no son válidas.');
  }
  const stockUnits = safeBigInt(product.stock_units, 'INVALID_STOCK', 'Las existencias del producto no son válidas.');
  if (stockUnits < 0n || stockUnits > MAX_STOCK_UNITS) throw new HttpError(422, 'INVALID_STOCK', 'Las existencias del producto no son válidas.');
  const ratio = product.subunits_per_unit == null
    ? null
    : safeBigInt(product.subunits_per_unit, 'INVALID_STOCK_CONFIGURATION', 'La equivalencia del producto no es válida.');

  if (ratio != null) {
    const stockSubunits = safeBigInt(product.stock_subunits, 'INVALID_STOCK_CONFIGURATION', 'Las existencias de subunidades necesitan revisión.');
    if (ratio <= 0n || stockSubunits < 0n || stockSubunits >= ratio) {
      throw new HttpError(409, 'INVALID_STOCK_CONFIGURATION', 'La equivalencia o las existencias de este producto necesitan revisión.');
    }
    const current = stockUnits * ratio + stockSubunits;
    const requested = units * ratio + subunits;
    if (current > MAX_SAFE || requested > MAX_SAFE) {
      throw new HttpError(422, 'STOCK_TOO_LARGE', 'La cantidad equivalente supera el límite de cálculo seguro. Revisa la configuración del inventario.');
    }
    if (requested > current) {
      throw new HttpError(409, 'INSUFFICIENT_STOCK', 'Las existencias no alcanzan para completar esta venta.');
    }
    const remaining = current - requested;
    return {
      units: fromSafeBigInt(remaining / ratio, 'INVALID_STOCK', 'El saldo calculado supera el límite seguro.'),
      subunits: fromSafeBigInt(remaining % ratio, 'INVALID_STOCK', 'El saldo calculado supera el límite seguro.'),
    };
  }

  // If the yield of a container is unknown (e.g. scoops per ice-cream tub),
  // unit sales consume containers; portion sales are tracked financially but cannot
  // truthfully deduct an unknown number of portions from container stock.
  if (product.sale_mode === 'SUBUNIT' && stockUnits === 0n && units === 0n && subunits > 0n) {
    return { units: 0, subunits: null };
  }
  if (units > stockUnits) {
    throw new HttpError(409, 'INSUFFICIENT_STOCK', 'No hay suficientes unidades completas disponibles.');
  }
  if (subunits > 0n && stockUnits - units <= 0n) {
    throw new HttpError(409, 'INSUFFICIENT_STOCK', 'Debe quedar al menos un recipiente disponible para registrar subunidades sin equivalencia conocida.');
  }
  return { units: fromSafeBigInt(stockUnits - units, 'INVALID_STOCK', 'El saldo calculado supera el límite seguro.'), subunits: null };
}

export function calculateInventoryMovementDelta(previous, next) {
  const previousUnits = safeBigInt(previous.units, 'INVALID_STOCK', 'Las existencias del movimiento no son válidas.');
  const nextUnits = safeBigInt(next.units, 'INVALID_STOCK', 'Las existencias del movimiento no son válidas.');
  const unitDelta = fromSafeBigInt(nextUnits - previousUnits, 'INVALID_STOCK', 'El movimiento supera el límite seguro.');
  if (previous.subunits == null || next.subunits == null) return { unitDelta, subunitDelta: null };
  const previousSubunits = safeBigInt(previous.subunits, 'INVALID_STOCK', 'Las subunidades del movimiento no son válidas.');
  const nextSubunits = safeBigInt(next.subunits, 'INVALID_STOCK', 'Las subunidades del movimiento no son válidas.');
  return {
    unitDelta,
    subunitDelta: fromSafeBigInt(nextSubunits - previousSubunits, 'INVALID_STOCK', 'El movimiento supera el límite seguro.'),
  };
}

export function calculateAfterAdjustment(product, unitDelta, subunitDelta) {
  const unitChange = safeBigInt(unitDelta, 'INVALID_QUANTITY', 'El ajuste de existencias no es válido.');
  const subunitChange = subunitDelta == null ? 0n : safeBigInt(subunitDelta, 'INVALID_QUANTITY', 'El ajuste de existencias no es válido.');
  const stockUnits = safeBigInt(product.stock_units, 'INVALID_STOCK', 'Las existencias actuales no son válidas.');
  if (stockUnits < 0n || stockUnits > MAX_STOCK_UNITS) throw new HttpError(422, 'INVALID_STOCK', 'Las existencias actuales no son válidas.');
  const ratio = product.subunits_per_unit == null ? null
    : safeBigInt(product.subunits_per_unit, 'INVALID_STOCK_CONFIGURATION', 'La equivalencia no es válida.');

  if (ratio != null) {
    const stockSubunits = safeBigInt(product.stock_subunits, 'INVALID_STOCK_CONFIGURATION', 'Las existencias de subunidades necesitan revisión.');
    if (ratio <= 0n || stockSubunits < 0n || stockSubunits >= ratio) {
      throw new HttpError(409, 'INVALID_STOCK_CONFIGURATION', 'Las existencias de subunidades necesitan revisión.');
    }
    const total = stockUnits * ratio + stockSubunits + unitChange * ratio + subunitChange;
    if (total < 0n) throw new HttpError(409, 'NEGATIVE_STOCK', 'El ajuste no puede dejar existencias negativas.');
    if (total > MAX_SAFE || total / ratio > MAX_STOCK_UNITS) throw new HttpError(422, 'STOCK_TOO_LARGE', 'El ajuste supera el límite seguro de existencias.');
    return {
      units: fromSafeBigInt(total / ratio, 'STOCK_TOO_LARGE', 'El ajuste supera el límite seguro de existencias.'),
      subunits: fromSafeBigInt(total % ratio, 'STOCK_TOO_LARGE', 'El ajuste supera el límite seguro de existencias.'),
    };
  }
  if (subunitChange !== 0n) {
    throw new HttpError(422, 'UNKNOWN_SUBUNIT_EQUIVALENCE', 'No se puede ajustar una cantidad exacta de subunidades si no se conoce la equivalencia.');
  }
  const next = stockUnits + unitChange;
  if (next < 0n) throw new HttpError(409, 'NEGATIVE_STOCK', 'El ajuste no puede dejar existencias negativas.');
  if (next > MAX_STOCK_UNITS) throw new HttpError(422, 'STOCK_TOO_LARGE', 'El ajuste supera el límite seguro de existencias.');
  return { units: fromSafeBigInt(next, 'STOCK_TOO_LARGE', 'El ajuste supera el límite seguro de existencias.'), subunits: null };
}

export function calculateAfterPhysicalCount(product, countedUnits, countedSubunits) {
  const countedWhole = safeBigInt(countedUnits, 'INVALID_PHYSICAL_COUNT', 'El conteo físico de unidades no es válido.');
  if (countedWhole < 0n || countedWhole > MAX_STOCK_UNITS) {
    throw new HttpError(422, 'INVALID_PHYSICAL_COUNT', 'El conteo físico de unidades está fuera del límite permitido.');
  }
  const stockUnits = safeBigInt(product.stock_units, 'INVALID_STOCK', 'Las existencias actuales no son válidas.');
  const ratio = product.subunits_per_unit == null
    ? null
    : safeBigInt(product.subunits_per_unit, 'INVALID_STOCK_CONFIGURATION', 'La equivalencia del producto no es válida.');
  let subunitDelta = null;
  let targetSubunits = null;
  if (ratio != null) {
    const target = safeBigInt(countedSubunits, 'INVALID_PHYSICAL_COUNT', 'Indica las subunidades contadas.');
    const current = safeBigInt(product.stock_subunits, 'INVALID_STOCK_CONFIGURATION', 'El saldo de subunidades necesita revisión.');
    if (ratio <= 0n || target < 0n || target >= ratio || current < 0n || current >= ratio) {
      throw new HttpError(422, 'INVALID_PHYSICAL_COUNT', 'El conteo de subunidades debe estar normalizado según la equivalencia.');
    }
    targetSubunits = target;
    subunitDelta = fromSafeBigInt(target - current, 'INVALID_PHYSICAL_COUNT', 'El delta de subunidades supera el límite seguro.');
  } else if (countedSubunits != null && countedSubunits !== 0 && countedSubunits !== '0') {
    throw new HttpError(422, 'UNKNOWN_SUBUNIT_EQUIVALENCE', 'No se pueden contar subunidades exactas si se desconoce su equivalencia.');
  }
  const unitDelta = fromSafeBigInt(countedWhole - stockUnits, 'INVALID_PHYSICAL_COUNT', 'El delta de unidades supera el límite seguro.');
  const balance = calculateAfterAdjustment(product, unitDelta, subunitDelta);
  if (balance.units !== Number(countedWhole) || balance.subunits !== (targetSubunits == null ? null : Number(targetSubunits))) {
    throw new HttpError(422, 'PHYSICAL_COUNT_MISMATCH', 'El conteo físico no coincide con el saldo normalizado.');
  }
  return { ...balance, unitDelta, subunitDelta };
}

export function validateProductPricing(input) {
  const mode = input.saleMode;
  if (!['UNIT', 'SUBUNIT', 'BOTH'].includes(mode)) throw new HttpError(422, 'INVALID_SALE_MODE', 'El formato de venta no es válido.');
  if (mode !== 'SUBUNIT' && (!Number.isSafeInteger(input.unitPriceCup) || input.unitPriceCup < 1)) {
    throw new HttpError(422, 'UNIT_PRICE_REQUIRED', 'El precio en CUP por unidad es obligatorio.');
  }
  if (mode !== 'UNIT' && (!Number.isSafeInteger(input.subunitPriceCup) || input.subunitPriceCup < 1)) {
    throw new HttpError(422, 'SUBUNIT_PRICE_REQUIRED', 'El precio en CUP por subunidad es obligatorio.');
  }
  if (input.subunitsPerUnit != null && (!Number.isSafeInteger(input.subunitsPerUnit) || input.subunitsPerUnit < 1 || input.subunitsPerUnit > 1_000_000)) {
    throw new HttpError(422, 'INVALID_SUBUNIT_RATIO', 'La equivalencia de subunidades no es válida.');
  }
  if (input.subunitsPerUnit != null && input.stockSubunits == null && input.isCreate === true) {
    throw new HttpError(422, 'SUBUNIT_STOCK_REQUIRED', 'Indica las subunidades disponibles cuando la equivalencia es conocida.');
  }
}
