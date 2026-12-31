'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

// Helper: re-require sdk + insights with a mocked loadActualAPI.
// Needed because actual/insights.js destructures loadActualAPI at module-load
// time (`const { loadActualAPI } = require('./sdk.js')`), so reassigning the
// property after-the-fact is ignored. The fix is to bust both modules from
// require.cache, monkey-patch the fresh sdk export BEFORE insights is required,
// then load insights — it will capture the patched function.
function loadInsightsWithMockSchedules(items, api = null) {
  const sdkPath      = require.resolve('../actual/sdk.js');
  const insightsPath = require.resolve('../actual/insights.js');
  delete require.cache[sdkPath];
  delete require.cache[insightsPath];
  const sdk = require('../actual/sdk.js');
  sdk.fetchSchedules = async () => items;
  sdk.loadActualAPI = async () => { if (!api) throw new Error('sem API no teste'); return api; };
  return require('../actual/insights.js');
}

test('fetchDebtTimeline: weekly R$300 debt shows ~R$1.300/mês, not R$300', () => {
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch1', name: 'Financ Semanal', completed: false,
    amount: -30000,
    date: { frequency: 'weekly', interval: 1, endMode: 'on date', endDate: '2099-01-01' },
    next_date: '2026-06-06',
  }]);
  return insights.fetchDebtTimeline().then(([d]) => {
    assert.ok(d.monthlyAmount > 100000, `expected ~R$1.300 (130000 cents), got ${d.monthlyAmount}`);
    assert.ok(d.monthlyAmount < 200000, `expected < R$2.000, got ${d.monthlyAmount}`);
  });
});

test('fetchDebtTimeline: monthly schedule stays unchanged', () => {
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch2', name: 'Aluguel', completed: false,
    amount: -200000,
    date: { frequency: 'monthly', interval: 1, endMode: 'on date', endDate: '2099-01-01' },
    next_date: '2026-06-06',
  }]);
  return insights.fetchDebtTimeline().then(([d]) => {
    assert.equal(d.monthlyAmount, 200000);
  });
});

test('fetchDebtTimeline: daily R$50 debt shows ~R$1.500/mês', () => {
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch3', name: 'Diária', completed: false,
    amount: -5000,
    date: { frequency: 'daily', interval: 1, endMode: 'on date', endDate: '2099-01-01' },
    next_date: '2026-06-06',
  }]);
  return insights.fetchDebtTimeline().then(([d]) => {
    assert.ok(d.monthlyAmount > 100000, `expected ~R$1.500 (150000 cents), got ${d.monthlyAmount}`);
    assert.ok(d.monthlyAmount < 200000, `expected < R$2.000, got ${d.monthlyAmount}`);
  });
});

test('fetchDebtTimeline: yearly R$12.000 debt normalizes to ~R$1.000/mês', () => {
  // Different constant divisor than weekly (×4.345) and daily (×30.437) —
  // yearly divides by 12. Catches a buggy fix that uses a "weekly constant"
  // for all non-monthly frequencies.
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch5', name: 'Anual', completed: false,
    amount: -1200000,
    date: { frequency: 'yearly', interval: 1, endMode: 'on date', endDate: '2099-01-01' },
    next_date: '2026-06-06',
  }]);
  return insights.fetchDebtTimeline().then(([d]) => {
    assert.equal(d.monthlyAmount, 100000);
  });
});

test('detectCashFlowPivots: weekly R$300 IS detected (was missed before fix)', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 1, 12) });
  // endDate in 2026 → monthsUntilEnd ≈ 6 ≤ 12-month horizon. A 2099 endDate
  // would set monthsUntilEnd >> 12, hiding the bug from the pivot filter.
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch4', name: 'Pivot Test', completed: false,
    amount: -30000,
    date: { frequency: 'weekly', interval: 1, endMode: 'on date', endDate: '2026-12-31' },
    next_date: '2026-06-06',
  }]);
  return insights.fetchDebtTimeline().then((timeline) => {
    const pivots = insights.detectCashFlowPivots(timeline);
    assert.ok(pivots.length > 0, 'weekly R$300 should be a cash-flow pivot after fix');
    assert.equal(pivots[0].name, 'Pivot Test');
    assert.ok(pivots[0].monthlyAmount > 100000);
  });
});

test('fetchDebtTimeline: com a API, a contagem são as datas reais (mês curto fica de fora)', async () => {
  const asked = [];
  const api = { getScheduleDates: async (date, options) => { asked.push({ date, options }); return ['2026-12-31', '2027-01-31', '2027-03-31']; } };
  const rule = { frequency: 'monthly', interval: 1, start: '2026-01-31', endMode: 'on_date', endDate: '2027-03-31' };
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch31', name: 'Financ Dia 31', completed: false, amount: -50000, date: rule, next_date: '2026-12-31',
  }], api);
  const [d] = await insights.fetchDebtTimeline();
  assert.equal(d.occurrencesLeft, 3, 'abr/2027 e fev/2027 não têm dia 31; a aproximação contaria 4');
  assert.deepEqual(asked, [{ date: rule, options: { start: '2026-12-31', end: '2027-03-31' } }]);
});

test('fetchDebtTimeline: a API recusa o agendamento -> cai na contagem aproximada', async () => {
  const api = { getScheduleDates: async () => { throw { type: 'APIError', message: 'recusado' }; } };
  // Regra distinta da do teste anterior: o sucesso memorizado não é reutilizado aqui.
  const rule = { frequency: 'monthly', interval: 1, start: '2026-01-30', endMode: 'on_date', endDate: '2027-03-30' };
  const insights = loadInsightsWithMockSchedules([{
    id: 'sch31', name: 'Financ Dia 31', completed: false, amount: -50000, date: rule, next_date: '2026-12-30',
  }], api);
  const [d] = await insights.fetchDebtTimeline();
  assert.equal(d.occurrencesLeft, 4);
});
