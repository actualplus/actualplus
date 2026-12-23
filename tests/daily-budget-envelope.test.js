'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeDailyBudgetEnvelope } = require('../actual/budget.js');
const { validateParameters } = require('../config/config-schema.js');
const { baseParameters } = require('./_setup');

function snapshot({ toBudget = 0, categories = [] } = {}) {
  return {
    mode: 'envelope', available: true,
    totals: { toBudget },
    groups: [{
      id: 'g1', name: 'Despesas', isIncome: false,
      categories: categories.map(category => ({
        id: category.id, name: category.name || category.id,
        balance: category.balance, capacity: category.capacity ?? category.balance,
      })),
    }],
  };
}

const now = new Date(2026, 4, 15); // 17 dias restantes em maio.

test('Envelope usa apenas o pool configurado e desconta schedules categorizados nele', () => {
  const result = computeDailyBudgetEnvelope({
    snapshot: snapshot({ categories: [
      { id: 'food', name: 'Restaurantes', balance: 100000 },
      { id: 'rent', name: 'Aluguel', balance: 300000 },
    ] }),
    categories: [{ id: 'food', rotulo: 'Restaurantes' }],
    schedules: [
      { id: 's1', name: 'Jantar', amount: -20000, categoryId: 'food' },
      { id: 's2', name: 'Aluguel', amount: -300000, categoryId: 'rent' },
    ],
    onBudgetBalances: { brl: { name: 'Conta', balance: 400000 } },
  }, now);

  assert.equal(result.available, true);
  assert.equal(result.components.poolBalance, 100000);
  assert.equal(result.components.pendingPoolSchedules, 20000);
  assert.equal(result.components.available, 80000);
  assert.equal(result.amount, Math.floor(80000 / 17));
  assert.equal(result.components.uncategorizedSchedules.length, 0);
});

test('Envelope fica indisponível sem pool, sem snapshot, com categoria removida, USD ou To Budget negativo', () => {
  const base = {
    snapshot: snapshot({ categories: [{ id: 'food', balance: 100000 }] }),
    categories: [{ id: 'food', rotulo: 'Restaurantes' }],
    onBudgetBalances: { brl: { name: 'Conta', balance: 100000 } },
  };
  assert.equal(computeDailyBudgetEnvelope({ ...base, categories: [] }, now).reason, 'envelope_pool_not_configured');
  assert.equal(computeDailyBudgetEnvelope({ ...base, snapshot: null }, now).reason, 'snapshot_unavailable');
  assert.equal(computeDailyBudgetEnvelope({ ...base, categories: [{ id: 'gone', rotulo: 'Removida' }] }, now).reason, 'envelope_category_missing');
  assert.equal(computeDailyBudgetEnvelope({ ...base, onBudgetBalances: { usd: { name: 'Conta USD', balance: 100 } } }, now).reason, 'mixed_currency_on_budget');
  assert.equal(computeDailyBudgetEnvelope({ ...base, snapshot: snapshot({ toBudget: -1, categories: [{ id: 'food', balance: 100000 }] }) }, now).reason, 'envelope_overallocated');
});

test('schedule sem categoria não entra no pool e deixa diagnóstico explícito', () => {
  const result = computeDailyBudgetEnvelope({
    snapshot: snapshot({ categories: [{ id: 'food', balance: 100000 }] }),
    categories: [{ id: 'food', rotulo: 'Restaurantes' }],
    schedules: [{ id: 's1', name: 'Sem categoria', amount: -90000 }],
  }, now);
  assert.equal(result.available, true);
  assert.equal(result.components.available, 100000);
  assert.deepEqual(result.components.uncategorizedSchedules, [{ id: 's1', name: 'Sem categoria', amount: 90000 }]);
});

test('schema valida categoryPairs por ID, rótulo e unicidade', () => {
  const base = baseParameters();
  assert.deepEqual(validateParameters({ ...base, categorias: { ...base.categorias, envelopeDiario: [{ id: 'food', rotulo: 'Restaurantes' }] } }).filter(e => e.path === 'categorias.envelopeDiario'), []);
  assert.match(validateParameters({ ...base, categorias: { ...base.categorias, envelopeDiario: [{ id: '', rotulo: 'x' }] } }).find(e => e.path === 'categorias.envelopeDiario')?.message || '', /ID/);
  assert.match(validateParameters({ ...base, categorias: { ...base.categorias, envelopeDiario: [{ id: 'food', rotulo: 'x' }, { id: 'food', rotulo: 'x' }] } }).find(e => e.path === 'categorias.envelopeDiario')?.message || '', /duas vezes/);
});
