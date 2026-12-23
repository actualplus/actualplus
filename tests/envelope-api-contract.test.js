'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/budget-semantics.js');
const {
  normalizeBudgetMonth,
  loadBudgetContext,
  unavailableBudgetMonth,
} = require('../actual/budget-semantics.js');
const { computeFundingDivergences } = require('../actual/forecast.js');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('contrato da API: Tracking e Envelope expõem bases distintas e estáveis', () => {
  const tracking = normalizeBudgetMonth(fixtures.trackingBudgetMonth(), 'tracking', { month: fixtures.month });
  const envelope = normalizeBudgetMonth(fixtures.envelopeBudgetMonth(), 'envelope', { month: fixtures.month });

  assert.deepEqual(
    [tracking.mode, tracking.available, tracking.source],
    ['tracking', true, 'actual-api'],
  );
  assert.deepEqual(
    [envelope.mode, envelope.available, envelope.source],
    ['envelope', true, 'actual-api'],
  );

  const trackingRent = tracking.groups[1].categories[0];
  assert.deepEqual(
    [trackingRent.allocated, trackingRent.spent, trackingRent.targetHeadroom, trackingRent.capacity],
    [100000, 400000, 200000, null],
  );

  const envelopeRent = envelope.groups[1].categories[0];
  assert.deepEqual(
    [envelopeRent.allocated, envelopeRent.capacity, envelopeRent.balance, envelopeRent.state],
    [100000, 600000, 200000, 'drawdown'],
  );
  assert.equal(envelope.groups[0].categories[0].allocated, null,
    'receita Envelope não pode ganhar uma meta sintética');
  assert.equal(envelope.totals.toBudget, 0);
  assert.equal(envelope.totals.fromLastMonth, 500000);
});

test('contrato da API: estados Envelope cobrem vazio, financiado, drawdown, negativo e reembolso', () => {
  const base = fixtures.envelopeBudgetMonth();
  const cases = /** @type {Array<[string, object]>} */ ([
    ['empty', { budgeted: 0, spent: 0, balance: 0, carryover: false }],
    ['funded', { budgeted: 100000, spent: -50000, balance: 50000, carryover: false }],
    ['drawdown', { budgeted: 100000, spent: -400000, balance: 200000, carryover: true }],
    ['overspent', { budgeted: 100000, spent: -150000, balance: -50000, carryover: false }],
    ['refund', { budgeted: 100000, spent: 30000, balance: 170000, carryover: true }],
  ]);

  for (const [expected, values] of cases) {
    const raw = clone(base);
    Object.assign(raw.categoryGroups[1].categories[0], values);
    const rent = normalizeBudgetMonth(raw, 'envelope', { month: fixtures.month }).groups[1].categories[0];
    assert.equal(rent.state, expected === 'refund' ? 'funded' : expected, expected);
    if (expected === 'refund') {
      assert.equal(rent.spent, 0);
      assert.equal(rent.netActivity, -30000);
      assert.ok(rent.capacity > rent.allocated);
    }
  }
});

test('contrato da API: mês ausente não vira zero e funding preserva null', async () => {
  const api = {
    getBudgetMonths: async () => ['2026-08'],
    getBudgetMonth: async () => fixtures.envelopeBudgetMonth(),
  };
  const context = await loadBudgetContext(['2026-07', '2026-08', '2026-09'], {
    api,
    readMode: () => 'envelope',
  });
  assert.deepEqual(context.missingMonths, ['2026-07', '2026-09']);
  assert.equal(context.snapshots.has('2026-07'), false);
  assert.deepEqual(
    unavailableBudgetMonth('2026-07', 'envelope', 'snapshot_missing'),
    unavailableBudgetMonth('2026-07', 'envelope', 'snapshot_missing'),
  );

  const funding = computeFundingDivergences({
    fcMonths: [202608, 202609],
    fundingReferenceMonth: 202608,
    expCats: [{ id: 'c-rent', cat: 'Aluguel', grp: 'Moradia' }],
    catData: { 'c-rent': { fc: { 202608: 120000, 202609: 100000 } } },
    budgetContextByMonth: context.snapshots,
  });
  assert.equal(funding.fundedExpenses[202608], 600000);
  assert.equal(funding.fundingGap[202608], -480000);
  assert.equal(funding.fundedExpenses[202609], null);
  assert.equal(funding.fundingGap[202609], null);
  assert.equal(funding.fundingAvailable[202609], false);
  assert.equal(funding.fundingReason[202609], 'future_funding_not_defined');
  assert.deepEqual(funding.divMonths, [202608]);
});
