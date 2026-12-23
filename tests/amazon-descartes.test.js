'use strict';
require('./_setup');
const { memoryCoverage } = require('./_amazon-coverage-memory');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { purchasesFromOrders, discardReasons, createAmazonPurchaseService } = require('../integrations/amazon-purchases');

const value = (label, cents, confidence = 'confirmed') => ({ label, cents, confidence });
const date = (confidence = 'confirmed') => ({ iso: '2026-11-04', source: 'x', confidence });
const detail = (extra = {}) => ({ scope: 'order', values: [value('total', 1000)], products: [],
  installments: { state: 'not_stated', entries: [] }, date: null, ...extra });
const order = (id, extra = {}) => ({ id, date: null, detail: detail(), detailError: null, ...extra });

const NOW = Date.parse('2026-11-11T12:00:00Z');

test('data só no detalhe provado vira a data da compra; a da lista tem prioridade', () => {
  const [fromDetail, fromList] = purchasesFromOrders([
    order('a', { detail: detail({ date: date() }) }),
    order('b', { date: { iso: '2026-10-01', source: 'x', confidence: 'confirmed' }, detail: detail({ date: date() }) }),
  ]);
  assert.equal(fromDetail.date, '2026-11-04');
  assert.equal(fromList.date, '2026-10-01');
});

test('data candidata no detalhe não gera compra', () => {
  assert.deepEqual(purchasesFromOrders([order('a', { detail: detail({ date: date('candidate') }) })]), []);
});

test('motivos de descarte: um código por pedido', () => {
  const orders = [
    order('a'),
    order('b', { detail: detail({ date: date('candidate') }) }),
    order('c', { detail: null }),
    order('d', { detail: detail({ scope: 'page', date: date() }) }),
    order('e', { detail: detail({ values: [], date: date() }) }),
    order('f', { detail: detail({ values: [value('total', 5, 'candidate')], date: date() }) }),
    order('g', { detail: detail({ date: date() }) }),
  ];
  assert.deepEqual(discardReasons(orders), { a: 'sem_data', b: 'data_candidata', c: 'sem_detalhe',
    d: 'escopo_nao_provado', e: 'total_ausente', f: 'total_candidato' });
});

test('listPurchases registra só códigos e contagens, sem dado do pedido', async () => {
  const orders = [order('702-1111111-2222222', { detail: detail({ products: [{ title: 'Copo secreto', confidence: 'confirmed' }] }) }),
    order('702-3333333-4444444'), order('702-5555555-6666666', { detail: null })];
  const lines = [];
  const service = createAmazonPurchaseService(() => ({ query: async () => ({ orders, coverage: {} }) }), line => lines.push(line), { coverage: memoryCoverage(), now: () => NOW });
  await service.listPurchases();
  assert.deepEqual(lines, ['[amazon] descartados: sem_data=2, sem_detalhe=1', '[amazon] cobertura: analisados=2 pendentes=1']);
  assert.doesNotMatch(lines.join(), /702-|Copo|1000|10,00/);
});

test('sem descartes, só a linha de cobertura é registrada', async () => {
  const lines = [];
  const orders = [order('a', { detail: detail({ date: date() }) })];
  await createAmazonPurchaseService(() => ({ query: async () => ({ orders, coverage: {} }) }), line => lines.push(line), { coverage: memoryCoverage(), now: () => NOW }).listPurchases();
  assert.deepEqual(lines, ['[amazon] cobertura: analisados=1 pendentes=0']);
});
