import test from 'node:test';
import assert from 'node:assert/strict';
import { productDto } from '../src/routes/product-shared.js';

function makeProduct(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Producto de prueba',
    description: '',
    category_name: 'Pruebas',
    image_path: null,
    unit_name: 'unidad',
    subunit_name: null,
    sale_mode: 'UNIT',
    subunits_per_unit: null,
    unit_price_cup: '100',
    unit_price_transfer: null,
    subunit_price_cup: null,
    subunit_price_transfer: null,
    stock_units: '5',
    stock_subunits: null,
    inventory_revision: '0',
    catalog_revision: '1',
    minimum_stock: '0',
    public_visible: true,
    active: true,
    updated_at: '2026-12-12T00:00:00.000Z',
    price_version: '22222222-2222-4222-8222-222222222222',
    ...overrides,
  };
}

test('productDto always sends the active flag required by Android inventory filtering', () => {
  assert.equal(productDto(makeProduct(), {}).active, true);
  assert.equal(productDto(makeProduct({ active: false }), {}).active, false);
});

test('public productDto also preserves active while hiding exact stock', () => {
  const dto = productDto(makeProduct({ stock_units: '5' }), {}, true);
  assert.equal(dto.active, true);
  assert.equal(dto.stockUnits, 1);
  assert.equal(dto.stockSubunits, null);
});
