'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/budget-semantics.js');
const {
  normalizeBudgetMonth,
  validateActualBudgetMonth,
  BudgetSnapshotError,
  unavailableBudgetMonth,
  loadBudgetContext,
  BudgetModeChangedDuringLoadError,
} = require('../actual/budget-semantics.js');

test('snapshot Tracking: preserva meta, atividade negativa e headroom', () => {
  const result = normalizeBudgetMonth(fixtures.trackingBudgetMonth(), 'tracking', {
    month: fixtures.month,
  });
  const rent = result.groups[1].categories[0];
  assert.equal(rent.allocated, 100000);
  assert.equal(rent.netActivity, 400000);
  assert.equal(rent.spent, 400000);
  assert.equal(rent.targetHeadroom, 200000);
  assert.equal(rent.carriedIn, null);
  assert.equal(rent.capacity, null);
  assert.equal(rent.hidden, false);
  assert.equal(result.groups[2].categories[0].hidden, true);
  assert.equal(result.totals.allocated, 1200000);
});

test('snapshot Envelope: deriva carry-in, capacidade, saldo e overspending', () => {
  const result = normalizeBudgetMonth(fixtures.envelopeBudgetMonth(), 'envelope', {
    month: fixtures.month,
  });
  const rent = result.groups[1].categories[0];
  assert.deepEqual({
    allocated: rent.allocated,
    netActivity: rent.netActivity,
    spent: rent.spent,
    balance: rent.balance,
    carriedIn: rent.carriedIn,
    capacity: rent.capacity,
    overspentAmount: rent.overspentAmount,
  }, {
    allocated: 100000,
    netActivity: 400000,
    spent: 400000,
    balance: 200000,
    carriedIn: 500000,
    capacity: 600000,
    overspentAmount: 0,
  });
  assert.equal(result.groups[0].categories[0].allocated, null, 'receita Envelope não tem meta');
  assert.equal(result.groups[1].categories[0].state, 'drawdown');
  assert.equal(result.groups[1].categories[0].hidden, false);
  assert.equal(result.groups[2].categories[0].hidden, true);
});

test('snapshot Envelope: reembolso mantém atividade assinada e aumenta saldo', () => {
  const raw = fixtures.envelopeBudgetMonth();
  raw.categoryGroups[1].categories[0].spent = 30000;
  const result = normalizeBudgetMonth(raw, 'envelope', {
    month: fixtures.month,
  });
  const rent = result.groups[1].categories[0];
  assert.equal(rent.netActivity, -30000);
  assert.equal(rent.spent, 0);
  assert.equal(rent.received, 30000);
  assert.equal(rent.capacity, 170000);
});

test('snapshot inválido: campo obrigatório ausente não vira zero', () => {
  const raw = { ...fixtures.envelopeBudgetMonth() };
  delete raw.totalIncome;
  assert.throws(() => validateActualBudgetMonth(raw, fixtures.month, 'envelope'), BudgetSnapshotError);
  assert.throws(() => normalizeBudgetMonth(raw, 'envelope', {
    month: fixtures.month,
  }), BudgetSnapshotError);
});

test('snapshot inválido: payload vazio e grupos vazios não viram orçamento zero', () => {
  assert.throws(() => validateActualBudgetMonth({}, fixtures.month, 'envelope'), BudgetSnapshotError);
  const raw = { ...fixtures.envelopeBudgetMonth(), categoryGroups: [] };
  assert.throws(() => validateActualBudgetMonth(raw, fixtures.month, 'envelope'), BudgetSnapshotError);
});

test('snapshot inválido: identificador ou nome ausente não é reconstruído', () => {
  const raw = fixtures.envelopeBudgetMonth();
  delete raw.categoryGroups[1].categories[0].id;
  assert.throws(() => normalizeBudgetMonth(raw, 'envelope', { month: fixtures.month }), BudgetSnapshotError);
});

test('snapshot inválido: categoria sem hidden booleano é rejeitada', () => {
  const missing = fixtures.envelopeBudgetMonth();
  delete missing.categoryGroups[1].categories[0].hidden;
  assert.throws(
    () => normalizeBudgetMonth(missing, 'envelope', { month: fixtures.month }),
    BudgetSnapshotError,
  );

  const invalid = fixtures.trackingBudgetMonth();
  invalid.categoryGroups[1].categories[0].hidden = 'false';
  assert.throws(
    () => normalizeBudgetMonth(invalid, 'tracking', { month: fixtures.month }),
    BudgetSnapshotError,
  );
});

test('snapshot inválido: mês do objeto precisa coincidir', () => {
  assert.throws(() => validateActualBudgetMonth(fixtures.envelopeBudgetMonth(), '2026-09', 'envelope'), BudgetSnapshotError);
});

// Reescreve o orçado das categorias de despesa mantendo o gasto: o saldo e o
// `toBudget` mudam do mesmo delta, como na planilha do Actual.
function withBudgeted(raw, budgetedFor) {
  let delta = 0;
  const categoryGroups = raw.categoryGroups.map(group => {
    if (group.is_income) return group;
    let groupDelta = 0;
    const categories = group.categories.map(category => {
      const budgeted = budgetedFor(category);
      groupDelta += budgeted - category.budgeted;
      return { ...category, budgeted, balance: category.balance + budgeted - category.budgeted };
    });
    delta += groupDelta;
    return { ...group, categories, budgeted: group.budgeted + groupDelta, balance: group.balance + groupDelta };
  });
  return {
    ...raw, categoryGroups,
    totalBudgeted: raw.totalBudgeted - delta,
    totalBalance: raw.totalBalance + delta,
    toBudget: raw.toBudget - delta,
  };
}

test('fronteira Envelope: mês anterior sai igual a um mês nunca orçado', () => {
  const funded = fixtures.envelopeBudgetMonth();
  const neverBudgeted = withBudgeted(funded, () => 0);
  // O finalize-opening zera o mês de corte orçando em cada categoria o que falta
  // para o saldo ir a zero: "financiado = gasto".
  const openingReset = withBudgeted(neverBudgeted, category => -category.balance);
  const reference = normalizeBudgetMonth(neverBudgeted, 'envelope', { month: fixtures.month, envelopeStart: '' });

  // Os números são os de um mês nunca orçado; o snapshot DIZ que o mês é anterior
  // ao Envelope, para quem o exibe não o chamar de "envelopes negativos".
  for (const raw of [funded, openingReset]) {
    assert.deepEqual(
      normalizeBudgetMonth(raw, 'envelope', { month: fixtures.month, envelopeStart: '2026-09' }),
      { ...reference, beforeEnvelopeStart: true },
    );
  }
  assert.equal(reference.beforeEnvelopeStart, undefined);
  const reset = normalizeBudgetMonth(openingReset, 'envelope', { month: fixtures.month, envelopeStart: '' });
  assert.ok(reset.totals.allocated > 0, 'sem fronteira o artefato da abertura aparece como orçado');
  assert.equal(reference.totals.allocated, 0);
});

test('fronteira Envelope: o próprio mês da fronteira e o Tracking são lidos como vieram', () => {
  const funded = fixtures.envelopeBudgetMonth();
  assert.deepEqual(
    normalizeBudgetMonth(funded, 'envelope', { month: fixtures.month, envelopeStart: fixtures.month }),
    normalizeBudgetMonth(funded, 'envelope', { month: fixtures.month, envelopeStart: '' }),
  );
  const tracking = fixtures.trackingBudgetMonth();
  assert.deepEqual(
    normalizeBudgetMonth(tracking, 'tracking', { month: fixtures.month, envelopeStart: '2026-09' }),
    normalizeBudgetMonth(tracking, 'tracking', { month: fixtures.month, envelopeStart: '' }),
  );
});

test('snapshot unavailable é explícito e não se parece com orçamento zerado', () => {
  const result = unavailableBudgetMonth(fixtures.month, 'envelope', 'snapshot_invalid');
  assert.equal(result.available, false);
  assert.equal(result.unavailableReason, 'snapshot_invalid');
  assert.equal(result.totals, null);
});

test('loadBudgetContext: carrega somente meses existentes e preserva ausência', async () => {
  const calls = [];
  const api = {
    getBudgetMonths: async () => ['2026-08'],
    getBudgetMonth: async month => { calls.push(month); return fixtures.envelopeBudgetMonth(); },
  };
  const context = await loadBudgetContext(['2026-07', '2026-08'], {
    api,
    readMode: () => 'envelope',
  });
  assert.deepEqual(calls, ['2026-08']);
  assert.deepEqual(context.missingMonths, ['2026-07']);
  assert.equal(context.snapshots.get('2026-08').available, true);
  assert.equal(context.snapshots.has('2026-07'), false);
});

test('loadBudgetContext: falha da API vira indisponibilidade explícita', async () => {
  const api = {
    getBudgetMonths: async () => ['2026-08'],
    getBudgetMonth: async () => { throw new Error('SDK unavailable'); },
  };
  const context = await loadBudgetContext(['2026-08'], {
    api,
    readMode: () => 'envelope',
  });
  assert.deepEqual(context.snapshots.get('2026-08'), unavailableBudgetMonth('2026-08', 'envelope', 'snapshot_api_error'));
});

test('loadBudgetContext: mudança única de modo repete a carga inteira', async () => {
  let modeReads = 0;
  let budgetCalls = 0;
  const api = {
    getBudgetMonths: async () => ['2026-08'],
    getBudgetMonth: async () => { budgetCalls++; return fixtures.envelopeBudgetMonth(); },
  };
  const context = await loadBudgetContext(['2026-08'], {
    api,
    readMode: () => (++modeReads === 1 ? 'tracking' : 'envelope'),
  });
  assert.equal(context.mode, 'envelope');
  assert.equal(budgetCalls, 2);
});

test('loadBudgetContext: segunda mudança de modo falha sem misturar snapshots', async () => {
  const api = {
    getBudgetMonths: async () => ['2026-08'],
    getBudgetMonth: async () => fixtures.envelopeBudgetMonth(),
  };
  assert.rejects(() => loadBudgetContext(['2026-08'], {
    api,
    readMode: (() => {
      let calls = 0;
      return () => (++calls % 2 === 1 ? 'tracking' : 'envelope');
    })(),
  }), BudgetModeChangedDuringLoadError);
});
