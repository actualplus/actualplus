'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeDiscoveredItems,
  persistDiscoveredItems,
  resolvePluggyItems,
} = require('../pluggy/items.js');

test('normalizeDiscoveredItems deduplica IDs e preserva instituição', () => {
  assert.deepEqual(normalizeDiscoveredItems([
    { id: '4c256d96-full', institutionName: ' Mercado Pago ' },
    { id: '4c256d96-full', institutionName: 'Mercado Pago' },
    { id: 'a7ad036e-full', institutionName: 'Santander' },
  ]), [
    { id: '4c256d96-full', institutionName: 'Mercado Pago' },
    { id: 'a7ad036e-full', institutionName: 'Santander' },
  ]);
});

test('descoberta malformada não é persistida', () => {
  const writes = [];
  const result = persistDiscoveredItems(
    [{ id: '4c256d96-full', institutionName: '' }],
    {
      now: new Date('2026-07-29T15:30:00.000Z'),
      saveState: value => writes.push(value),
    },
  );

  assert.equal(result, null);
  assert.deepEqual(writes, []);
});

test('descoberta válida persiste catálogo e instante', () => {
  const writes = [];
  const result = persistDiscoveredItems(
    [{ id: '4c256d96-full', institutionName: 'Mercado Pago' }],
    {
      now: new Date('2026-07-29T15:30:00.000Z'),
      saveState: value => writes.push(value),
    },
  );

  const expected = {
    items: [{ id: '4c256d96-full', institutionName: 'Mercado Pago' }],
    discoveredAt: '2026-07-29T15:30:00.000Z',
  };
  assert.deepEqual(result, expected);
  assert.deepEqual(writes, [{ pluggyItemsCatalog: expected }]);
});

test('resolvePluggyItems prioriza a descoberta atual e depois o cache', () => {
  const cached = {
    pluggyItemsCatalog: {
      items: [{ id: 'cached-id', institutionName: 'Santander' }],
      discoveredAt: '2026-07-28T12:00:00.000Z',
    },
  };

  assert.deepEqual(resolvePluggyItems({
    currentItems: [{ id: 'current-id', institutionName: 'Mercado Pago' }],
    state: cached,
  }), [{ id: 'current-id', institutionName: 'Mercado Pago' }]);

  assert.deepEqual(resolvePluggyItems({
    currentItems: [],
    state: cached,
  }), [{ id: 'cached-id', institutionName: 'Santander' }]);
});

test('sem descoberta e sem cache não há item — nenhuma lista configurada responde por eles', () => {
  assert.deepEqual(resolvePluggyItems({ currentItems: [], state: {} }), []);
});

test('catálogo cacheado malformado não vale: lista vazia sem IDs configurados', () => {
  assert.deepEqual(resolvePluggyItems({
    state: {
      pluggyItemsCatalog: {
        items: [{ id: 'cached-id', institutionName: '' }],
        discoveredAt: '2026-07-28T12:00:00.000Z',
      },
    },
    configuredItemIds: [],
  }), []);
});

test('resolvePluggyItems preserva o catálogo válido e acrescenta IDs registrados na configuração', () => {
  const state = {
    pluggyItemsCatalog: {
      items: [{ id: 'cached-id', institutionName: 'Santander' }],
      discoveredAt: '2026-07-28T12:00:00.000Z',
    },
  };
  assert.deepEqual(resolvePluggyItems({
    state,
    configuredItemIds: ['novo-id', 'cached-id'],
  }), [
    { id: 'cached-id', institutionName: 'Santander' },
    { id: 'novo-id', institutionName: 'Item novo-id' },
  ]);
});

test('instalação nova sem catálogo usa os IDs configurados pelo fluxo oficial', () => {
  assert.deepEqual(resolvePluggyItems({
    state: {},
    configuredItemIds: ['item-oficial', { id: 'item-nomeado', institutionName: 'Banco' }],
  }), [
    { id: 'item-oficial', institutionName: 'Item item-ofi' },
    { id: 'item-nomeado', institutionName: 'Banco' },
  ]);
});
