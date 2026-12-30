'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { futureBalanceItems, futureTip } = require('../web/dashboard-model.js');

const scheduled = (technical = -1300000) => ({
  income: 4000000, expense: 3300000, net: 700000, technical,
});
const ready = (extra = {}) => ({
  available: true, unscheduled: 500000, budgetedIncome: 0, balance: -1100000, ...extra,
});
const rows = view => view.items.map(item => [item.key, item.value.replace(/\s/g, ' ')]);

test('parcelas e saldo previsto ficam visíveis, com o sinal da conta', () => {
  const view = futureBalanceItems(scheduled(), ready());
  assert.deepEqual(rows(view), [
    ['transfers', '−R$ 13.000,00'],
    ['unscheduled', '−R$ 5.000,00'],
    ['balance', '−R$ 11.000,00'],
  ]);
  assert.equal(view.missing, false);
});

test('parcela zero não aparece; receita só orçada aparece para a conta fechar', () => {
  assert.deepEqual(rows(futureBalanceItems(scheduled(0), ready({ budgetedIncome: 70000 })))
    .map(row => row[0]), ['unscheduled', 'budgetedIncome', 'balance']);
});

test('sem parcela nenhuma a tela fica como antes', () => {
  const view = futureBalanceItems(scheduled(0),
    ready({ unscheduled: 0, balance: 700000 }));
  assert.deepEqual(view, { items: [], missing: false });
});

test('sem orçado: avisa e não publica saldo previsto', () => {
  const view = futureBalanceItems(scheduled(), { available: false });
  assert.deepEqual(rows(view).map(row => row[0]), ['transfers']);
  assert.equal(view.missing, true);
  assert.equal(futureBalanceItems(scheduled(0), { available: false }).missing, true);
});

test('resposta antiga em cache, sem o bloco, não vira falta de orçado', () => {
  assert.equal(futureBalanceItems(scheduled(0), undefined).missing, false);
});

test('tooltip do saldo previsto explica sem repetir os valores visíveis', () => {
  const tip = futureTip(scheduled(), '2099-02', ready());
  assert.doesNotMatch(tip, /R\$/);
  assert.match(tip, /orçamento/);
  assert.match(futureTip(scheduled(0), '2099-02', ready({ unscheduled: 0 })), /R\$/);
});
