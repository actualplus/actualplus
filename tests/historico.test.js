'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');
const {
  _lastNMonths, _monthLabel, _abDateToIso, _summarizeMonth,
  _buildProjecao, _buildScheduleCategoryMap,
  _occurrencesInWindow, _expandScheduleRows, _fetchMonthlyProjection,
  fetchProjecaoCaixa, fetchCashOpeningBalance, fetchCashBalanceHistory, fetchHistoricoCompleto,
  fetchKnownCashEvents, fetchOffBudgetProjectionInputs,
} = require('../actual/historico.js');
const { _fetchKnownCashTimeline } = require('../actual/cash-events.js');
const { _parseScheduleAmount } = require('../actual/db.js');
const config = require('../config/config.js');
const { buildHistoryView } = require('../web/relatorios-model.js');

test('_lastNMonths returns n months in ascending order', () => {
  const months = _lastNMonths(3);
  assert.equal(months.length, 3);
  assert.match(months[0], /^\d{4}-\d{2}$/);
  assert.ok(months[0] < months[1] && months[1] < months[2]);
  // All are strictly before current month
  const now = new Date();
  const cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  assert.ok(months[months.length - 1] < cur);
});

test('_lastNMonths(6) returns exactly 6 entries', () => {
  assert.equal(_lastNMonths(6).length, 6);
});

test('_lastNMonths termina no mês passado selecionado', () => {
  assert.deepEqual(_lastNMonths(6, '2026-04'), [
    '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04',
  ]);
});

test('_lastNMonths limita mês corrente ou futuro ao último mês fechado', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-05-15T12:00:00-03:00') });
  assert.deepEqual(_lastNMonths(2, '2026-05'), ['2026-03', '2026-04']);
  assert.deepEqual(_lastNMonths(2, '2026-09'), ['2026-03', '2026-04']);
});

test('_monthLabel formats Jan correctly', () => {
  assert.equal(_monthLabel('2026-01'), 'Jan/26');
});

test('_monthLabel formats Dec correctly', () => {
  assert.equal(_monthLabel('2025-12'), 'Dez/25');
});

test('_monthLabel formats Jun correctly', () => {
  assert.equal(_monthLabel('2026-06'), 'Jun/26');
});

test('_abDateToIso converts 20260613 to 2026-06-13', () => {
  assert.equal(_abDateToIso(20260613), '2026-06-13');
});

test('_abDateToIso converts 20250101 to 2025-01-01', () => {
  assert.equal(_abDateToIso(20250101), '2025-01-01');
});

test('_summarizeMonth handles null report gracefully', () => {
  const result = _summarizeMonth('2026-01', null);
  assert.equal(result.month, '2026-01');
  assert.equal(result.label, 'Jan/26');
  assert.equal(result.incomeEffective, 0);
  assert.equal(result.savingsRate, null);
  assert.equal(result.leftInCash, null, 'sem relatório, caixa é ausência, não zero');
  assert.equal(result.fixedRatioPct, null);
  assert.equal(result.fixedRatioMax, null);
  assert.equal(result.savingsRateTarget, null);
  assert.deepEqual(result.fixosGroups, []);
  assert.deepEqual(result.guiltFreeGroups, []);
});

test('_summarizeMonth leva o Ficou em caixa do resumo do mês, o mesmo do Dashboard', () => {
  const { buildAllocationSummary } = require('../actual/insights.js');
  const report = {
    income: { effective: 1000000, received: 1000000, budgeted: 1000000 },
    fixos: { spent: 400000 }, guiltFree: { spent: 100000 },
    investimento: { spent: 150000, netFlow: 150000 }, reserva: { spent: 50000, netFlow: 50000 },
  };
  assert.equal(_summarizeMonth('2026-01', report).leftInCash, 300000);
  assert.equal(buildAllocationSummary(report).monthResult.cash, 300000);
});

test('_summarizeMonth: Envelope sem receita legível não inventa o Ficou em caixa', () => {
  const report = {
    budgetSemantics: { mode: 'envelope', available: false }, income: {},
    fixos: { spent: 400000 },
  };
  assert.equal(_summarizeMonth('2026-01', report).leftInCash, null);
});

test('_summarizeMonth propaga fixedRatioMax do report (fonte única da meta)', () => {
  const report = {
    income:       { effective: 100000, received: 100000, budgeted: 100000 },
    fixos:        { spent: 50000, budgeted: 55000, groups: [] },
    guiltFree:    { spent: 20000, budgeted: 25000, groups: [] },
    other:        { spent: 5000,  budgeted: 0,     groups: [] },
    investimento: { spent: 10000 },
    reserva:      { spent: 5000 },
    fixedRatioMax: 0.70,
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.fixedRatioMax, 0.70);
});

test('_summarizeMonth computa savingsRateTarget dos aportes agendados do mês', () => {
  const report = {
    income:             { effective: 100000, received: 100000, budgeted: 100000 },
    fixos:              { spent: 50000, budgeted: 55000, groups: [] },
    guiltFree:          { spent: 20000, budgeted: 25000, groups: [] },
    other:              { spent: 5000,  budgeted: 0,     groups: [] },
    investimento:       { spent: 10000, budgeted: 20000 },
    reserva:            { spent: 5000,  budgeted: 10000 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.savingsRateTarget, 30);
});

test('_summarizeMonth computes savingsRate correctly', () => {
  const report = {
    income:      { effective: 100000, received: 100000, budgeted: 100000 },
    fixos:       { spent: 50000, budgeted: 55000, groups: [] },
    guiltFree:   { spent: 20000, budgeted: 25000, groups: [] },
    other:       { spent: 5000,  budgeted: 0,     groups: [] },
    investimento: { spent: 10000 },
    reserva:      { spent: 5000 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.savingsRate, 15);      // (10000+5000)/100000*100
  assert.equal(result.totalOperational, 75000);
  assert.equal(result.fixedRatioPct, 50);    // round(50000/100000*100) — fixos/receita, não fixos/operacional
  assert.equal(result.investSpent, 10000);
  assert.equal(result.reservaSpent, 5000);
});

test('_summarizeMonth: contributionsAvailable só existe com conta de investimento ou reserva', () => {
  const base = { income: { effective: 100000, received: 100000 }, fixos: { spent: 0, groups: [] } };
  const none = _summarizeMonth('2026-01', {
    ...base, investimento: { spent: 0, available: false }, reserva: { spent: 0, available: false },
  });
  const onlyReserve = _summarizeMonth('2026-01', {
    ...base, investimento: { spent: 0, available: false }, reserva: { spent: 0, available: true },
  });
  assert.equal(none.contributionsAvailable, false);
  assert.equal(onlyReserve.contributionsAvailable, true);
  assert.equal(_summarizeMonth('2026-01', null).contributionsAvailable, false);
});

test('_summarizeMonth computes totalOperational correctly', () => {
  const report = {
    income:      { effective: 100000, received: 100000, budgeted: 100000 },
    fixos:       { spent: 50000, budgeted: 55000, groups: [] },
    guiltFree:   { spent: 20000, budgeted: 25000, groups: [] },
    other:       { spent: 5000,  budgeted: 0,     groups: [] },
    investimento: { spent: 10000 },
    reserva:      { spent: 5000 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.totalOperational, 75000); // fixedSpent + guiltFreeSpent + otherSpent
});

// `totalOperational` e `totalExpenses` respondem perguntas diferentes e por isso
// coexistem: o primeiro é a base das RAZÕES (taxa de poupança, rigidez), que
// comparam contra a receita usando só despesa visível; o segundo é a base do
// gráfico de FLUXO "Receita × Despesa", onde deixar gasto oculto e
// não-categorizado de fora faria o líquido do mês sair melhor do que foi.
test('_summarizeMonth expõe totalExpenses com oculto e não-categorizado', () => {
  const report = {
    income:       { effective: 100000, received: 100000, budgeted: 100000 },
    fixos:        { spent: 50000, budgeted: 55000, groups: [] },
    guiltFree:    { spent: 20000, budgeted: 25000, groups: [] },
    other:        { spent: 5000,  budgeted: 0,     groups: [] },
    investimento: { spent: 10000 },
    reserva:      { spent: 5000 },
    expenses:     { total: 82000, hidden: 3000, uncategorized: 4000 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.totalExpenses, 82000);
  assert.equal(result.totalOperational, 75000,
    'totalOperational não pode absorver o oculto/não-categorizado — as razões '
    + 'que dependem dele mudariam de valor de tabela');
  assert.equal(result.totalExpenses - result.totalOperational, 7000,
    'a diferença entre os dois É o gasto que as razões não enxergam');
});

test('_summarizeMonth: report sem expenses devolve totalExpenses 0, não undefined', () => {
  assert.equal(_summarizeMonth('2026-01', null).totalExpenses, 0);
});

test('Relatórios: só Orçado vs Realizado usa o gasto antes da folha', () => {
  const cases = [
    { fixedSpent: 1100000, budgetSpent: 950000, budgetAvailable: true, budgeted: 1000000, delta: -50000 },
    { fixedSpent: 950000, budgetSpent: undefined, budgetAvailable: true, budgeted: 1000000, delta: -50000 },
    { fixedSpent: 1100000, budgetSpent: 950000, budgetAvailable: false, budgeted: null, delta: null },
    // O estorno supera os descontos do mês, reduzindo o Fixos total.
    { fixedSpent: 930000, budgetSpent: 950000, budgetAvailable: true, budgeted: 1000000, delta: -50000 },
  ];
  for (const { fixedSpent, budgetSpent, budgetAvailable, budgeted, delta } of cases) {
    const totalExpenses = fixedSpent + 10000;
    const month = _summarizeMonth('2026-01', {
      income: { effective: 2000000 },
      fixos: { spent: fixedSpent, budgetSpent, budgeted: budgeted ?? 0 },
      expenses: { total: totalExpenses },
      budgetSemantics: { available: budgetAvailable },
    });
    const [view] = buildHistoryView({ meses: [month] }).months;
    assert.deepEqual(view.budgetComparison, { budgeted, spent: 950000, delta });
    assert.equal(view.fixedSpent, fixedSpent);
    assert.equal(view.fixedRatioPct, Math.round(fixedSpent / 20000));
    assert.equal(view.totalExpenses, totalExpenses);
    assert.equal(view.expenseReais, totalExpenses / 100);
  }
});

// ── incomeRecurring / incomeVariable ─────────────────────────────────────────

test('_summarizeMonth separa receita recorrente (salário) de variável (13º/reembolsos)', () => {
  const report = {
    income: {
      effective: 100000, received: 100000, budgeted: 100000,
      categories: [
        { name: '💼 Salário Líquido', budgeted: 80000, received: 80000 },
        { name: '🎁 13º / Férias / Bônus', budgeted: 0, received: 15000 },
        { name: '↩️ Reembolsos', budgeted: 0, received: 5000 },
      ],
    },
    fixos:        { spent: 0, budgeted: 0, groups: [] },
    guiltFree:    { spent: 0, budgeted: 0, groups: [] },
    other:        { spent: 0, budgeted: 0, groups: [] },
    investimento: { spent: 0 },
    reserva:      { spent: 0 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.incomeRecurring, 80000);
  assert.equal(result.incomeVariable, 20000);
});

const SEM_DESPESA = {
  fixos:        { spent: 0, budgeted: 0, groups: [] },
  guiltFree:    { spent: 0, budgeted: 0, groups: [] },
  other:        { spent: 0, budgeted: 0, groups: [] },
  investimento: { spent: 0 },
  reserva:      { spent: 0 },
};

test('_summarizeMonth não decide pelo nome: "Saldos Iniciais" sem lançamento marcado é receita variável', () => {
  const report = {
    ...SEM_DESPESA,
    income: {
      effective: 150000, received: 150000, budgeted: 100000,
      categories: [
        { name: '💼 Salário Líquido', budgeted: 100000, received: 100000 },
        { name: 'Saldos Iniciais', budgeted: 0, received: 50000 },
      ],
    },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.incomeRecurring, 100000);
  assert.equal(result.incomeVariable, 50000);
});

test('_summarizeMonth sem report ou sem income.categories retorna recorrente/variável zerados', () => {
  const result = _summarizeMonth('2026-01', null);
  assert.equal(result.incomeRecurring, 0);
  assert.equal(result.incomeVariable, 0);
});

test('_summarizeMonth returns null savingsRate when no income', () => {
  const report = {
    income:      { effective: 0, received: 0, budgeted: 0 },
    fixos:       { spent: 10000, budgeted: 0, groups: [] },
    guiltFree:   { spent: 5000,  budgeted: 0, groups: [] },
    other:       { spent: 0,     budgeted: 0, groups: [] },
    investimento: { spent: 0 },
    reserva:      { spent: 0 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.savingsRate, null);
  // fixedRatioPct também é null sem receita — evita ratio sem sentido (antes usava
  // totalOperational como base e daria 67% mesmo com receita zero).
  assert.equal(result.fixedRatioPct, null);
});

// ── _parseScheduleAmount ──────────────────────────────────────────────────────

test('_parseScheduleAmount returns number as-is', () => {
  assert.equal(_parseScheduleAmount(-50000), -50000);
  assert.equal(_parseScheduleAmount(100000), 100000);
});

test('_parseScheduleAmount averages num1+num2 from JSON range', () => {
  assert.equal(_parseScheduleAmount(JSON.stringify({ num1: -40000, num2: -60000 })), -50000);
});

test('_parseScheduleAmount returns 0 for invalid input', () => {
  assert.equal(_parseScheduleAmount('not-json'), 0);

  assert.equal(_parseScheduleAmount(null), 0);
});

// ── _buildProjecao ────────────────────────────────────────────────────────────

test('_buildProjecao: income before expense on same day', () => {
  const rows = [
    { name: 'Despesa',  next_date: 20260620, _amount: -30000 },
    { name: 'Salário',  next_date: 20260620, _amount:  80000 },
  ];
  const result = _buildProjecao(rows);
  assert.equal(result.length, 2);
  assert.equal(result[0].name, 'Salário');   // income first: every agenda board lists credit first
  assert.equal(result[1].name, 'Despesa');
  assert.equal(result[0].cumulative, 80000);
  assert.equal(result[1].cumulative, 50000);
});

test('_buildProjecao: input order does not affect output (determinism)', () => {
  const rowsAsc = [
    { name: 'Salário',  next_date: 20260620, _amount:  80000 },
    { name: 'Despesa',  next_date: 20260620, _amount: -30000 },
  ];
  const rowsDesc = [
    { name: 'Despesa',  next_date: 20260620, _amount: -30000 },
    { name: 'Salário',  next_date: 20260620, _amount:  80000 },
  ];
  const a = _buildProjecao(rowsAsc);
  const b = _buildProjecao(rowsDesc);
  assert.deepEqual(a, b);
});

test('_buildProjecao: distinct days maintain chronological order', () => {
  const rows = [
    { name: 'Despesa',  next_date: 20260625, _amount: -10000 },
    { name: 'Salário',  next_date: 20260620, _amount:  80000 },
  ];
  const result = _buildProjecao(rows);
  assert.equal(result[0].date, '2026-06-20');
  assert.equal(result[1].date, '2026-06-25');
  assert.equal(result[0].cumulative, 80000);
  assert.equal(result[1].cumulative, 70000);
});

test('_buildProjecao: catId sai no payload, resolvido da linha ou das ações do schedule', () => {
  // A página de Projeção usa o catId para saber quais linhas estão fora do
  // cenário what-if. Só o nome da categoria não serve: pode repetir entre grupos.
  const catById = { 'cat-x': { cat: 'Aluguel', grp: 'Moradia' } };
  const rows = [
    { name: 'Transação futura', next_date: 20260620, _amount: -1000, catId: 'cat-x' },
    { name: 'Agendamento', next_date: 20260621, _amount: -2000,
      _actions: JSON.stringify([{ op: 'set', field: 'category', value: 'cat-x' }]) },
    { name: 'Sem categoria', next_date: 20260622, _amount: -3000 },
  ];
  const result = _buildProjecao(rows, catById);

  assert.equal(result[0].catId, 'cat-x', 'catId da própria linha tem precedência');
  assert.equal(result[1].catId, 'cat-x', 'resolvido de _actions');
  assert.equal(result[2].catId, null, 'sem categoria vira null, não undefined');
  assert.equal(result[0].category, 'Aluguel', 'o nome continua vindo junto');
});

test('_buildProjecao: JSON range _amount is handled correctly', () => {
  const rows = [
    { name: 'Variável', next_date: 20260620, _amount: JSON.stringify({ num1: -20000, num2: -40000 }) },
  ];
  const result = _buildProjecao(rows);
  assert.equal(result[0].amount, -30000);   // average of -20000 and -40000
  assert.equal(result[0].cumulative, -30000);
});

test('_buildProjecao: zero amount precedes expenses on the same day', () => {
  const rows = [
    { name: 'Despesa', next_date: 20260620, _amount: -10000 },
    { name: 'Zero',    next_date: 20260620, _amount:       0 },
    { name: 'Receita',   next_date: 20260620, _amount:  20000 },
  ];
  const result = _buildProjecao(rows);
  // Zero (amount >= 0) shares the income bucket; expenses are applied last.
  const names = result.map(r => r.name);
  assert.equal(names[2], 'Despesa');
  assert.ok(names.indexOf('Zero') < names.indexOf('Despesa'));
  assert.ok(names.indexOf('Receita') < names.indexOf('Despesa'));
});

test('_buildProjecao: resolves category/group from _actions via catById', () => {
  const catById = { cat1: { cat: 'Mercado', grp: 'Fixos' } };
  const rows = [
    { name: 'Supermercado', next_date: 20260620, _amount: -10000,
      _actions: JSON.stringify([{ field: 'category', op: 'set', value: 'cat1' }]) },
  ];
  const result = _buildProjecao(rows, catById);
  assert.equal(result[0].category, 'Mercado');
  assert.equal(result[0].group, 'Fixos');
});

test('_buildProjecao: schedule without category action yields null category/group', () => {
  const rows = [{ name: 'Sem categoria', next_date: 20260620, _amount: -10000 }];
  const result = _buildProjecao(rows, {});
  assert.equal(result[0].category, null);
  assert.equal(result[0].group, null);
});

test('_buildProjecao: category id not found in catById yields null category/group', () => {
  const rows = [
    { name: 'Categoria órfã', next_date: 20260620, _amount: -10000,
      _actions: JSON.stringify([{ field: 'category', op: 'set', value: 'ghost' }]) },
  ];
  const result = _buildProjecao(rows, {});
  assert.equal(result[0].category, null);
  assert.equal(result[0].group, null);
});

test('_buildProjecao: empty input returns empty array', () => {
  assert.deepEqual(_buildProjecao([]), []);
});

test('_buildProjecao: cumulative starts from the opening balance, not zero', () => {
  const rows = [
    { name: 'Despesa', next_date: 20260620, _amount: -30000 },
    { name: 'Salário', next_date: 20260625, _amount: 80000 },
  ];
  const result = _buildProjecao(rows, {}, 500000);
  assert.equal(result[0].cumulative, 470000, 'opening balance minus the expense');
  assert.equal(result[1].cumulative, 550000, 'plus the income on the next occurrence');
});

test('_buildProjecao: opening balance defaults to zero when omitted', () => {
  const rows = [{ name: 'Despesa', next_date: 20260620, _amount: -30000 }];
  const result = _buildProjecao(rows);
  assert.equal(result[0].cumulative, -30000);
});

// ── _buildScheduleCategoryMap ──────────────────────────────────────────────────

test('_buildScheduleCategoryMap: resolves category/group from _actions via catById', () => {
  const catById = { cat1: { cat: 'Mercado', grp: 'Fixos' } };
  const rows = [
    { id: 'sched1', _actions: JSON.stringify([{ field: 'category', op: 'set', value: 'cat1' }]) },
  ];
  const result = _buildScheduleCategoryMap(rows, catById);
  assert.deepEqual(result.sched1, { category: 'Mercado', group: 'Fixos', catId: 'cat1' });
});

test('_buildScheduleCategoryMap: schedule without _actions yields null category/group', () => {
  const result = _buildScheduleCategoryMap([{ id: 'sched1' }], {});
  assert.deepEqual(result.sched1, { category: null, group: null, catId: null });
});

test('_buildScheduleCategoryMap: category id not found in catById yields null category/group', () => {
  const rows = [
    { id: 'sched1', _actions: JSON.stringify([{ field: 'category', op: 'set', value: 'ghost' }]) },
  ];
  const result = _buildScheduleCategoryMap(rows, {});
  assert.deepEqual(result.sched1, { category: null, group: null, catId: null });
});

test('_buildScheduleCategoryMap: empty input returns empty map', () => {
  assert.deepEqual(_buildScheduleCategoryMap([], {}), {});
});

// ── _summarizeMonth ───────────────────────────────────────────────────────────

test('_summarizeMonth maps fixosGroups array', () => {
  const report = {
    income:      { effective: 0, received: 0, budgeted: 0 },
    fixos:       { spent: 30000, budgeted: 30000, groups: [
      { group: 'Moradia', spent: 20000, budgeted: 20000, categories: [] },
      { group: 'Transporte', spent: 10000, budgeted: 10000, categories: [] },
    ]},
    guiltFree:   { spent: 0, budgeted: 0, groups: [] },
    other:       { spent: 0, budgeted: 0, groups: [] },
    investimento: { spent: 0 },
    reserva:      { spent: 0 },
  };
  const result = _summarizeMonth('2026-01', report);
  assert.equal(result.fixosGroups.length, 2);
  assert.equal(result.fixosGroups[0].group, 'Moradia');
  assert.equal(result.fixosGroups[0].spent, 20000);
  assert.equal(result.fixosGroups[0].budgeted, 20000);
});

// ── _occurrencesInWindow ──────────────────────────────────────────────────────

// Helper: monthly rule JSON
const monthly = (start, opts = {}) => JSON.stringify({
  start, interval: 1, frequency: 'monthly', patterns: [],
  skipWeekend: false, weekendSolveMode: 'after', endMode: 'never', ...opts,
});

test('_occurrencesInWindow: monthly in-window schedule appears once when no second occurrence fits', () => {
  // Window: 20260625 (today) → 20260715 (end). Monthly on 28th → only June 28 fits.
  const row = { name: 'X', next_date: 20260628, _amount: -5000, _date: monthly('2026-05-28') };
  const res = _occurrencesInWindow(row, 20260615, 20260714);
  assert.equal(res.length, 1);
  assert.equal(res[0].next_date, 20260628);
});

test('_occurrencesInWindow: monthly schedule appears twice when both occurrences fit in 60d window', () => {
  // Window: 20260615 → 20260814 (60 days). Monthly on 25th → Jun 25 and Jul 25 both fit.
  const row = { name: 'Salário', next_date: 20260625, _amount: 500000, _date: monthly('2026-05-25') };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  const dates_ = res.map(r => r.next_date);
  assert.ok(dates_.includes(20260625), 'June 25 should appear');
  assert.ok(dates_.includes(20260725), 'July 25 should appear');
});

test('_occurrencesInWindow: overdue schedule (next_date before today) generates future occurrences', () => {
  // Schedule was due June 5, today is June 15 → June 5 excluded, July 5 included.
  const row = { name: 'Companhia de Água', next_date: 20260605, _amount: -8000, _date: monthly('2026-05-05') };
  const res = _occurrencesInWindow(row, 20260615, 20260814);
  const dates_ = res.map(r => r.next_date);
  assert.ok(!dates_.includes(20260605), 'June 5 (past) must not appear');
  assert.ok(dates_.includes(20260705), 'July 5 should appear');
});

test('_occurrencesInWindow: skipWeekend pushes Saturday to Monday', () => {
  // July 25 2026 is Saturday → should become Monday July 27.
  const row = {
    name: 'Salário', next_date: 20260625, _amount: 500000,
    _date: monthly('2026-05-25', { skipWeekend: true, weekendSolveMode: 'after' }),
  };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  const dates_ = res.map(r => r.next_date);
  assert.ok(dates_.includes(20260727), 'July 27 (Monday after Sat 25) should appear');
  assert.ok(!dates_.includes(20260725), 'Saturday July 25 must not appear');
});

test('_occurrencesInWindow: patterns value=-1 (last day of month)', () => {
  // Monthly on last day. June last = 30, July last = 31.
  const rule = JSON.stringify({
    start: '2026-05-31', interval: 1, frequency: 'monthly',
    patterns: [{ value: -1, type: 'day' }],
    skipWeekend: false, weekendSolveMode: 'after', endMode: 'never',
  });
  const row = { name: 'Dom', next_date: 20260630, _amount: -20000, _date: rule };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  const dates_ = res.map(r => r.next_date);
  assert.ok(dates_.includes(20260630), 'June 30 should appear');
  assert.ok(dates_.includes(20260731), 'July 31 should appear');
});

test('_occurrencesInWindow: on_date endMode stops at rule end date', () => {
  const rule = JSON.stringify({
    start: '2026-05-25', interval: 1, frequency: 'monthly', patterns: [],
    skipWeekend: false, weekendSolveMode: 'after', endMode: 'on_date', endDate: '2026-07-01',
  });
  const row = { name: 'Renegociação', next_date: 20260625, _amount: -10000, _date: rule };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  const dates_ = res.map(r => r.next_date);
  assert.ok(dates_.includes(20260625), 'June 25 before end date should appear');
  assert.ok(!dates_.includes(20260725), 'July 25 after end date must not appear');
});

test('_occurrencesInWindow: after_n_occurrences para no total N mesmo com next_date já na 3ª ocorrência', () => {
  const monthlyRule = monthly('2026-06-05', {
    endMode: 'after_n_occurrences', endOccurrences: 4,
  });
  const monthlyRows = _occurrencesInWindow({
    name: 'Parcelamento mensal', next_date: 20260805, _amount: -10000, _date: monthlyRule,
  }, 20260801, 20261130);
  assert.deepEqual(monthlyRows.map(row => row.next_date), [20260805, 20260905],
    'a 3ª e a 4ª parcelas restam; outubro já seria uma 5ª fantasma');

  const weeklyRule = JSON.stringify({
    start: '2026-08-01', interval: 1, frequency: 'weekly', patterns: [],
    skipWeekend: false, weekendSolveMode: 'after',
    endMode: 'after_n_occurrences', endOccurrences: 5,
  });
  const weeklyRows = _occurrencesInWindow({
    name: 'Parcelamento semanal', next_date: 20260815, _amount: -5000, _date: weeklyRule,
  }, 20260801, 20260930);
  assert.deepEqual(weeklyRows.map(row => row.next_date), [20260815, 20260822, 20260829],
    'a janela começa na 3ª de 5 ocorrências; setembro não pode ganhar parcelas extras');
});

test('_occurrencesInWindow: yearly schedule appears once in 60d window', () => {
  const rule = JSON.stringify({
    start: '2025-07-07', interval: 1, frequency: 'yearly', patterns: [],
    skipWeekend: false, weekendSolveMode: 'after', endMode: 'never',
  });
  const row = { name: 'Aniversário', next_date: 20260707, _amount: 0, _date: rule };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  assert.equal(res.length, 1);
  assert.equal(res[0].next_date, 20260707);
});

test('_occurrencesInWindow: one-time schedule (_date null) appears once in window', () => {
  const row = { name: 'Viagem', next_date: 20260620, _amount: -150000, _date: null };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  assert.equal(res.length, 1);
  assert.equal(res[0].next_date, 20260620);
});

test('_occurrencesInWindow: one-time schedule outside window returns empty', () => {
  const row = { name: 'Viagem', next_date: 20260101, _amount: -150000, _date: null };
  const res = _occurrencesInWindow(row, 20260614, 20260814);
  assert.equal(res.length, 0);
});

// ── _expandScheduleRows ───────────────────────────────────────────────────────

test('_expandScheduleRows: deduplicates nothing — two schedules on same day both appear', () => {
  const rows = [
    { name: 'A', next_date: 20260625, _amount: -5000, _date: monthly('2026-05-25') },
    { name: 'B', next_date: 20260625, _amount: -3000, _date: monthly('2026-05-25') },
  ];
  const res = _expandScheduleRows(rows, 20260614, 20260714);
  assert.equal(res.filter(r => r.name === 'A').length, 1);
  assert.equal(res.filter(r => r.name === 'B').length, 1);
});

test('_expandScheduleRows: fills the 60d gap by expanding monthly recurrences', () => {
  // Simulates the reported bug: iCloud monthly on 11th, next_date Jul 11.
  // Window extends to Aug 14 → Aug 11 should also appear.
  const rows = [
    { name: 'iCloud', next_date: 20260711, _amount: -6690,
      _date: monthly('2026-04-11', { skipWeekend: false }) },
  ];
  const res = _expandScheduleRows(rows, 20260615, 20260814);
  const dates_ = res.map(r => r.next_date);
  assert.ok(dates_.includes(20260711), 'Jul 11 should appear');
  assert.ok(dates_.includes(20260811), 'Aug 11 should appear (gap filled)');
});

test('fetchProjecaoMes: retorna null para mes passado', () => {
  const { fetchProjecaoMes } = require('../actual/historico.js');
  const result = fetchProjecaoMes('2020-01');
  assert.equal(result, null);
});

test('fetchProjecaoMes: retorna null para mes futuro', () => {
  const { fetchProjecaoMes } = require('../actual/historico.js');
  const result = fetchProjecaoMes('2099-12');
  assert.equal(result, null);
});

// ─── projeção mensal canônica ────────────────────────────────────────────────

function makeMonthlyProjectionDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT, schedule TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT,
      description TEXT, notes TEXT, starting_balance_flag INTEGER DEFAULT 0, parent_id TEXT
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (
      id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE v_schedules (
      id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0,
      next_date INTEGER, _date TEXT, _account TEXT, _payee TEXT,
      tombstone INTEGER DEFAULT 0, _actions TEXT,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT
    );
  `);
  db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl', 'Conta Corrente', 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_usd', 'Cartão USD', 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_off', 'Conta fora do orçamento', 1);
  db.prepare('INSERT INTO category_groups (id,name,is_income) VALUES (?,?,?)').run('g_regular', 'Moradia', 0);
  db.prepare('INSERT INTO category_groups (id,name,is_income) VALUES (?,?,?)').run('g_xfers', '🔄 Xfers', 0);
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_regular', 'Condomínio', 'g_regular');
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_xfers', 'Transferência', 'g_xfers');
  db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_native', 'Conta destino', 'acc_brl');

  const weekly = JSON.stringify({
    frequency: 'weekly', interval: 1, start: '2026-08-01',
    skipWeekend: false, endMode: 'never', patterns: [],
  });
  const action = category => JSON.stringify([{ field: 'category', op: 'set', value: category }]);
  const insertSchedule = db.prepare(`
    INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  insertSchedule.run('weekly', 'Semanal', -10000, 0, 20260801, weekly, 'acc_brl', 'p1', 0, action('c_regular'));
  insertSchedule.run('usd', 'Assinatura USD', -50000, 0, 20260810, null, 'acc_usd', 'p2', 0, action('c_regular'));
  insertSchedule.run('xfer', 'Aporte interno', -70000, 0, 20260812, null, 'acc_brl', 'p3', 0, action('c_xfers'));
  insertSchedule.run('native', 'Transferência nativa', -90000, 0, 20260814, null, 'acc_brl', 'p_native', 0, action('c_regular'));

  db.prepare(`
    INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run('paid-week-1', -10000, 20260801, 'c_regular', 'acc_brl', 'weekly', 0, 0, null);
  return db;
}

test('_fetchMonthlyProjection reconcilia ocorrências, inclui Xfers externo e filtra USD/internas', () => {
  const db = makeMonthlyProjectionDb();
  try {
    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));

    assert.deepEqual(projection.byDay.get(8), {
      income: 0, expense: 10000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 10000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
    assert.equal(projection.byDay.has(15), true);
    assert.equal(projection.byDay.has(22), true);
    assert.equal(projection.byDay.has(29), true);
    assert.equal(projection.byDay.has(10), false, 'schedule em conta USD deve ser excluído');
    assert.equal(projection.byDay.get(12).forecast.technical, -70000, 'Xfers externo move o caixa');
    assert.equal(projection.byDay.get(12).forecast.expense, 0);
    assert.equal(projection.byDay.has(14), false, 'schedule com payee de transferência nativa deve ser excluído');
    assert.equal(projection.actual.expense, 10000);
    assert.equal(projection.forecast.expense, 40000);
    assert.equal(projection.total.net, projection.actual.net + projection.forecast.net);
    assert.equal([...projection.byDay.values()].reduce((sum, day) => sum + day.expense, 0), projection.total.expense);
    assert.equal(projection.saidas, 50000);
    assert.equal(projection.liquido, -50000, 'Xfers sem vínculo é transferência e não desconta do líquido');
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: crédito agendado sem categoria é abatimento, como no realizado', () => {
  const db = makeMonthlyProjectionDb();
  try {
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('credito-sem-categoria', 'Crédito sem categoria',
      10000, 0, 20260818, null, 'acc_brl', null, 0, '[]');
    db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('credito-realizado', 10000, 20260803, null,
      'acc_brl', null, 0, 0, null);

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));

    const realizado = projection.byDay.get(3).actual;
    assert.deepEqual({ income: realizado.income, refund: realizado.refund },
      { income: 0, refund: 10000 },
      'a fonte canônica trata crédito sem categoria de receita como abatimento');

    const previsto = projection.byDay.get(18).forecast;
    assert.deepEqual({ income: previsto.income, refund: previsto.refund, expense: previsto.expense },
      { income: 0, refund: 10000, expense: -10000 },
      'o agendado precisa ter a mesma natureza do realizado, não virar receita');
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: empréstimo agendado em 📥 Empréstimos muda o caixa do dia, não o resultado', () => {
  const db = makeMonthlyProjectionDb();
  const debtAnterior = config.actualBudget.debtCategories;
  config.actualBudget.debtCategories = [{ id: 'c_loan', rotulo: '📥 Empréstimos', tipo: 'categoria' }];
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_loan', '📥 Empréstimos', 'g_xfers');
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('loan', 'Pagamento de empréstimo', -500000, 0,
      20260825, null, 'acc_brl', null, 0,
      JSON.stringify([{ field: 'category', op: 'set', value: 'c_loan' }]));

    const future = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    assert.equal(future.byDay.get(25).forecast.technical, -500000,
      'a saída de empréstimo move o caixa previsto sem virar despesa');
    assert.equal(future.byDay.get(25).forecast.expense, 0);
    assert.equal(future.forecast.technical, -570000,
      'empréstimo e o Xfers externo do cenário compõem o técnico previsto');
    assert.equal(future.forecast.net, future.forecast.income - future.forecast.expense,
      'o resultado previsto do mês não desconta a devolução do empréstimo');
    assert.equal(future.total.net, future.actual.net + future.forecast.net,
      'o total soma os resultados de realizado e previsto');

    db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('loan-paid', -500000, 20260825,
      'c_loan', 'acc_brl', 'loan', 0, 0, null);
    const paid = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 26));
    assert.equal(paid.byDay.get(25).forecast.technical, 0,
      'a ocorrência paga não volta como previsão');
    assert.equal(paid.byDay.get(25).actual.technical, -500000,
      'o realizado entra uma única vez, na linha técnica');
    assert.equal(paid.actual.net, paid.actual.income - paid.actual.expense,
      'o resultado realizado não desconta o empréstimo');
    assert.equal(paid.total.net, paid.actual.net + paid.forecast.net,
      'o total não repete o realizado no previsto');
  } finally {
    config.actualBudget.debtCategories = debtAnterior;
    db.close();
  }
});

test('_fetchMonthlyProjection: aporte agendado em Investimentos não muda o resultado e reduz o caixa', () => {
  const db = makeMonthlyProjectionDb();
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_invest', 'Investimentos', 'g_xfers');
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('aporte', 'Aporte em Investimentos', -300000, 0,
      20260820, null, 'acc_brl', null, 0,
      JSON.stringify([{ field: 'category', op: 'set', value: 'c_invest' }]));

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    const day = projection.byDay.get(20);
    assert.equal(day.forecast.technical, -300000,
      'o aporte continua nomeado na linha Transferências');
    assert.equal(day.forecast.expense, 0, 'aporte não vira despesa');
    assert.equal(projection.forecast.technical, -370000,
      'o aporte compõe o total de transferências do mês');
    assert.equal(projection.forecast.net, projection.forecast.income - projection.forecast.expense,
      'o aporte NÃO desconta do resultado previsto');

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 2));
    assert.equal(tl.days[19].cash, -300000,
      'o dinheiro sai da conta corrente: o caixa do dia reduz');
    assert.equal(tl.days[19].forecast.technical, -300000);
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: realizado de empréstimo e aporte movem o caixa, não o resultado', () => {
  const db = makeMonthlyProjectionDb();
  const debtAnterior = config.actualBudget.debtCategories;
  config.actualBudget.debtCategories = [{ id: 'c_loan', rotulo: '📥 Empréstimos', tipo: 'categoria' }];
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_loan', '📥 Empréstimos', 'g_xfers');
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_invest', 'Investimentos', 'g_xfers');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    insert.run('loan-caixa', -500000, 20260803, 'c_loan', 'acc_brl', null, 0, 0, null);
    insert.run('aporte-caixa', -300000, 20260803, 'c_invest', 'acc_brl', null, 0, 0, null);

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    const day = projection.byDay.get(3);
    assert.equal(day.actual.technical, -800000,
      'empréstimo e aporte movem o caixa sem virar receita nem despesa');
    assert.equal(projection.actual.technical, -800000);
    assert.equal(projection.actual.net, projection.actual.income - projection.actual.expense,
      'o resultado realizado não desconta nem empréstimo nem aporte');
    assert.equal(projection.total.net, projection.actual.net + projection.forecast.net,
      'o total não repete o realizado');
  } finally {
    config.actualBudget.debtCategories = debtAnterior;
    db.close();
  }
});

/** @param {string} category categoria do agendamento para a conta de empréstimo */
function projectLoanSchedule(category) {
  const db = makeMonthlyProjectionDb();
  const contasAnteriores = config.actualBudget.contas;
  config.actualBudget.contas = [...contasAnteriores, { id: 'acc_loan', rotulo: 'Empréstimo', papel: 'emprestimo' }];
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_loan', 'Empréstimo', 1);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_loan_acct', 'Conta do empréstimo', 'acc_loan');
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('loan-acct', 'Parcela do empréstimo', -500000, 0,
      20260820, null, 'acc_brl', 'p_loan_acct', 0,
      JSON.stringify([{ field: 'category', op: 'set', value: category }]));

    return _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
  } finally {
    config.actualBudget.contas = contasAnteriores;
    db.close();
  }
}

test('_fetchMonthlyProjection: transferência para conta de papel empréstimo muda o caixa, não o resultado', () => {
  const projection = projectLoanSchedule('c_xfers');
  assert.equal(projection.byDay.get(20).forecast.technical, -500000,
    'a saída cruza o perímetro de caixa');
  assert.equal(projection.forecast.net, projection.forecast.income - projection.forecast.expense,
    'a devolução não reduz o resultado');
});

test('_fetchMonthlyProjection: transferência para empréstimo com categoria de despesa é despesa', () => {
  const day = projectLoanSchedule('c_regular').byDay.get(20);
  assert.equal(day.forecast.technical, 0);
  assert.equal(day.forecast.expense, 500000);
});

test('_fetchMonthlyProjection: transferência interna entre contas on-budget não muda caixa nem resultado', () => {
  const db = makeMonthlyProjectionDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl_2', 'Reserva', 0);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_internal', 'Conta própria', 'acc_brl_2');
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('internal', 'Aporte para a Reserva', -30000, 0,
      20260820, null, 'acc_brl', 'p_internal', 0,
      JSON.stringify([{ field: 'category', op: 'set', value: 'c_xfers' }]));

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    assert.equal(projection.byDay.has(20), false,
      'transferência entre contas do orçamento fica fora do perímetro de caixa');
    assert.equal(projection.forecast.technical, -70000,
      'só o Xfers externo do cenário é técnico; a conta própria não entra');
    assert.equal(projection.forecast.net, projection.forecast.income - projection.forecast.expense,
      'o resultado previsto não muda com transferência interna');
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: empréstimo recebido e devolução movem o caixa e ficam fora do resultado', () => {
  const db = makeMonthlyProjectionDb();
  const contasAnteriores = config.actualBudget.contas;
  config.actualBudget.contas = [...contasAnteriores, { id: 'acc_loan', rotulo: 'Empréstimo', papel: 'emprestimo' }];
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_loan', 'Empréstimo', 1);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_loan_acct', 'Empréstimo', 'acc_loan');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    // Pernas nativas: entrada do empréstimo em 05/08 e devolução em 06/08.
    insert.run('loan-in', 1500000, 20260805, null, 'acc_brl', null, 0, 0, 'loan-in-peer', 'p_loan_acct');
    insert.run('loan-in-peer', -1500000, 20260805, null, 'acc_loan', null, 0, 0, null, null);
    insert.run('loan-out', -500000, 20260806, null, 'acc_brl', null, 0, 0, 'loan-out-peer', 'p_loan_acct');
    insert.run('loan-out-peer', 500000, 20260806, null, 'acc_loan', null, 0, 0, null, null);
    const insertSchedule = db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertSchedule.run('loan-in-sched', 'Empréstimo recebido', 1500000, 0,
      20260818, null, 'acc_brl', 'p_loan_acct', 0, '[]');
    insertSchedule.run('loan-out-sched', 'Devolução de empréstimo', -500000, 0,
      20260819, null, 'acc_brl', 'p_loan_acct', 0, '[]');

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    const received = projection.byDay.get(5).actual;
    assert.equal(received.technical, 1500000,
      'o empréstimo recebido move o caixa e aparece em Transferências');
    assert.equal(projection.byDay.get(6).actual.technical, -500000,
      'a devolução também move o caixa do dia');
    assert.equal(projection.actual.technical, 1000000, 'as duas pernas compõem o técnico');
    assert.equal(projection.actual.income, 0, 'empréstimo recebido não vira receita');
    assert.equal(projection.actual.expense, 10000, 'a despesa do cenário não muda');
    assert.equal(projection.actual.net, projection.actual.income - projection.actual.expense,
      'nem a entrada nem a devolução entram no resultado realizado');

    const scheduled = projection.byDay.get(18).forecast;
    assert.equal(scheduled.technical, 1500000,
      'o empréstimo agendado recebido também fica em Transferências');
    assert.equal(projection.byDay.get(19).forecast.technical, -500000,
      'a devolução agendada move o caixa previsto');
    assert.equal(projection.forecast.technical, 930000,
      'além do empréstimo, só o Xfers externo do cenário compõe o técnico previsto');
    assert.equal(projection.forecast.income, 0, 'empréstimo agendado recebido não vira receita');
    assert.equal(projection.forecast.net, projection.forecast.income - projection.forecast.expense,
      'a devolução agendada não entra no resultado previsto');
    assert.equal(projection.total.net, projection.actual.net + projection.forecast.net,
      'o total soma resultado realizado e previsto, sem empréstimo');

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[4].cash, 1500000,
      'a entrada de empréstimo continua no caixa do dia');
    assert.equal(tl.days[5].cash, -500000,
      'a devolução reduz o caixa do dia');
    assert.equal(tl.days[17].cash, 1500000,
      'o empréstimo agendado também entra no caixa do dia');
  } finally {
    config.actualBudget.contas = contasAnteriores;
    db.close();
  }
});

test('_fetchMonthlyProjection: transferência para conta on-budget de papel empréstimo não muda caixa nem resultado', () => {
  const db = makeMonthlyProjectionDb();
  const contasAnteriores = config.actualBudget.contas;
  config.actualBudget.contas = [...contasAnteriores, { id: 'acc_loan_on', rotulo: 'Empréstimo', papel: 'emprestimo' }];
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_loan_on', 'Empréstimo', 0);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_loan_on', 'Empréstimo', 'acc_loan_on');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('to-loan', -500000, 20260804, null, 'acc_brl', null, 0, 0, 'to-loan-peer', 'p_loan_on');
    // As duas pernas vinculadas: a transferência interna não é receita nem despesa.
    insert.run('to-loan-peer', 500000, 20260804, null, 'acc_loan_on', null, 0, 0, 'to-loan', null);
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('to-loan-sched', 'Transferência para o empréstimo', -500000, 0,
      20260820, null, 'acc_brl', 'p_loan_on', 0, '[]');

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.byDay.get(4).actual.technical, 0,
      'a transferência não cruza o perímetro de caixa');
    assert.equal(projection.actual.net, projection.actual.income - projection.actual.expense,
      'o resultado realizado não muda');
    assert.equal(projection.byDay.has(20), false,
      'o previsto já exclui a transferência entre contas do orçamento');
    assert.equal(projection.forecast.net, projection.forecast.income - projection.forecast.expense,
      'realizado e previsto concordam no perímetro de caixa');
  } finally {
    config.actualBudget.contas = contasAnteriores;
    db.close();
  }
});

// ─── Caixa do dia × resultado: a mesma transferência muda um, não o outro ────

function makeCleanCashDb() {
  const db = makeMonthlyProjectionDb();
  db.exec('DELETE FROM transactions; DELETE FROM v_schedules;');
  return db;
}

test('caixa do dia: devolução de empréstimo de 500.000 sai do caixa e não do resultado do mês', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_loan', 'Empréstimos', 'g_xfers');
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('devolucao', 'Devolução de empréstimo', -500000, 0,
      20260825, null, 'acc_brl', null, 0,
      JSON.stringify([{ field: 'category', op: 'set', value: 'c_loan' }]));

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.forecast.net, 0, 'o resultado do mês não desconta a devolução');
    assert.equal(projection.byDay.get(25).forecast.technical, -500000,
      'a devolução é transferência, não despesa');
    assert.equal(projection.byDay.get(25).income - projection.byDay.get(25).expense, 0);

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[24].cash, -500000, 'o caixa do dia desconta a devolução');
    assert.equal(tl.days[24].income - tl.days[24].expense, 0,
      'o resultado do dia permanece zero');
  } finally {
    db.close();
  }
});

test('caixa do dia: empréstimo recebido de 1.500.000 entra no caixa, não na receita nem no resultado', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_loan', 'Empréstimo', 'acc_off');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('entrada', 1500000, 20260805, null, 'acc_brl', null, 0, 0, 'entrada-peer', 'p_loan');
    insert.run('entrada-peer', -1500000, 20260805, null, 'acc_off', null, 0, 0, 'entrada', null);

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.actual.income, 0, 'empréstimo recebido não vira receita');
    assert.equal(projection.actual.net, 0, 'empréstimo recebido não vira resultado');
    assert.equal(projection.byDay.get(5).actual.technical, 1500000);

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[4].cash, 1500000, 'o caixa do dia recebe o empréstimo');
    assert.equal(tl.days[4].income, 0);
  } finally {
    db.close();
  }
});

test('caixa do dia: aporte de 300.000 reduz o caixa e não o resultado', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_invest', 'Investimentos', 'g_xfers');
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('aporte', 'Aporte em Investimentos', -300000, 0,
      20260820, null, 'acc_brl', null, 0,
      JSON.stringify([{ field: 'category', op: 'set', value: 'c_invest' }]));

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.forecast.net, 0, 'o aporte não reduz o resultado');
    assert.equal(projection.byDay.get(20).forecast.technical, -300000);

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[19].cash, -300000, 'o aporte reduz o caixa do dia');
    assert.equal(tl.days[19].income - tl.days[19].expense, 0);
  } finally {
    db.close();
  }
});

test('caixa do dia: transferência interna entre contas do orçamento não altera caixa nem resultado', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl_2', 'Reserva', 0);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_internal', 'Conta própria', 'acc_brl_2');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('interna-sai', -30000, 20260804, null, 'acc_brl', null, 0, 0, 'interna-entra', 'p_internal');
    insert.run('interna-entra', 30000, 20260804, null, 'acc_brl_2', null, 0, 0, 'interna-sai', null);
    db.prepare(`INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('interna-sched', 'Transferência interna', -30000, 0,
      20260820, null, 'acc_brl', 'p_internal', 0, '[]');

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.actual.net, 0, 'a transferência interna não muda o resultado');
    assert.equal(projection.actual.technical, 0, 'a transferência interna não cruza o perímetro');
    assert.equal(projection.byDay.has(20), false, 'o previsto também exclui a conta própria');
    assert.equal(projection.forecast.net, 0);

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[3].cash, 0, 'o caixa do dia não muda entre contas do orçamento');
  } finally {
    db.close();
  }
});

test('caixa do dia: transferência interna em datas diferentes concilia cada dia com o razão', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl_2', 'Reserva', 0);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_internal', 'Conta própria', 'acc_brl_2');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('interna-entra', 100, 20260804, null, 'acc_brl_2', null, 0, 0, 'interna-sai', null);
    insert.run('interna-sai', -100, 20260805, null, 'acc_brl', null, 0, 0, 'interna-entra', 'p_internal');

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.byDay.get(4).actual.technical, 100,
      'o crédito entra na sua data contábil');
    assert.equal(projection.byDay.get(5).actual.technical, -100,
      'o débito sai na sua data contábil');
    assert.equal(projection.actual.technical, 0, 'a transferência interna não compõe o técnico');
    assert.equal(projection.actual.net, 0, 'a transferência interna não muda o resultado');

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[3].cash, 100, 'a célula preserva a entrada de 04/08');
    assert.equal(tl.days[4].cash, -100, 'a célula preserva a saída de 05/08');
    let cumulative = tl.saldoInicial;
    for (const day of tl.days) {
      cumulative += day.cash;
      const cut = require('../lib/dates.js').abDateInt(new Date(2026, 7, day.day + 1));
      assert.equal(cumulative, fetchCashOpeningBalance(db, cut), `saldo do dia ${day.day}`);
    }
  } finally {
    db.close();
  }
});

test('caixa do dia: perna realizada antes do corte não é neutralizada quando a contraparte está no futuro', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl_2', 'Reserva', 0);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_internal', 'Conta própria', 'acc_brl_2');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('interna-sai', -10000, 20260805, null, 'acc_brl', null, 0, 0, 'interna-entra', 'p_internal');
    insert.run('interna-entra', 10000, 20260812, null, 'acc_brl_2', null, 0, 0, 'interna-sai', null);

    const now = new Date(2026, 7, 10);
    const projection = _fetchMonthlyProjection(db, '2026-08', now);
    assert.equal(projection.byDay.get(5).actual.technical, -10000,
      'a perna realizada não pode ser zerada sem a contraparte até o corte');
    assert.equal(projection.byDay.get(12).forecast.technical, 10000,
      'a contraparte futura preserva a entrada em sua data contábil');

    const tl = timelineOf(db, '2026-08', now);
    assert.equal(tl.days[4].cash, -10000, 'o caixa de 05/08 mantém a saída realizada');
    let run = tl.saldoInicial;
    for (const day of tl.days.slice(0, 10)) run += day.cash;
    assert.equal(run, fetchCashOpeningBalance(db, 20260811),
      'a linha acumulada no último dia realizado bate com o saldo medido');

    // Quando a contraparte vira realizada, as duas pernas se anulam e o mês
    // fecha no saldo medido, sem evento previsto duplicado.
    const depois = new Date(2026, 7, 14);
    const realizado = _fetchMonthlyProjection(db, '2026-08', depois);
    assert.equal(realizado.byDay.get(5).actual.technical, -10000,
      'a realização da contraparte não reescreve o caixa de 05/08');
    assert.equal(realizado.byDay.get(12).actual.technical, 10000,
      'a contraparte entra em sua data contábil');
    assert.equal(realizado.byDay.get(12).forecast.technical, 0,
      'lançamento já realizado não pode virar previsto duplicado');
    const tlDepois = timelineOf(db, '2026-08', depois);
    const soma = tlDepois.days.reduce((sum, day) => sum + day.cash, 0);
    assert.equal(tlDepois.saldoInicial + soma, fetchCashOpeningBalance(db, 20260901),
      'as duas pernas realizadas fecham no saldo medido do mês seguinte');
  } finally {
    db.close();
  }
});

test('caixa do dia: par com conta fora do orçamento continua movendo o caixa', () => {
  const db = makeCleanCashDb();
  try {
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('emprestimo-off', 100, 20260804, null, 'acc_off', null, 0, 0, 'emprestimo', null);
    insert.run('emprestimo', -100, 20260805, null, 'acc_brl', null, 0, 0, 'emprestimo-off', 'p_loan');

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.byDay.get(5).actual.technical, -100,
      'a perna on-budget de uma transferência externa continua saindo do caixa');

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[4].cash, -100, 'o caixa do dia desconta a transferência externa');
  } finally {
    db.close();
  }
});

test('caixa do dia: lançamento externo sem par continua movendo o caixa', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('pix-xfers', 100, 20260805, 'c_xfers', 'acc_brl',
      null, 0, 0, null, null);

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(projection.byDay.get(5).actual.technical, 100,
      'PIX em Xfers sem vínculo é transferência externa e move o caixa');

    const tl = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(tl.days[4].cash, 100, 'o caixa do dia recebe a transferência externa');
  } finally {
    db.close();
  }
});

test('caixa do dia: par interno que cruza a virada do mês continua movendo ± e fecha no saldo medido', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl_2', 'Reserva', 0);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_internal', 'Conta própria', 'acc_brl_2');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('interna-sai', -100, 20260831, null, 'acc_brl', null, 0, 0, 'interna-entra', 'p_internal');
    insert.run('interna-entra', 100, 20260901, null, 'acc_brl_2', null, 0, 0, 'interna-sai', null);

    const now = new Date(2026, 8, 15);
    const agosto = timelineOf(db, '2026-08', now);
    assert.equal(agosto.days[30].cash, -100,
      'a perna de 31/08 sai do caixa: o dinheiro já deixou o perímetro medido');
    const setembro = timelineOf(db, '2026-09', now);
    assert.equal(setembro.days[0].cash, 100, 'a perna de 01/09 entra no caixa');

    const fechamentos = [
      { month: '2026-08', lastDay: 31, nextMonth: 20260901 },
      { month: '2026-09', lastDay: 1, nextMonth: 20260902 },
    ];
    for (const { month, lastDay, nextMonth } of fechamentos) {
      const tl = timelineOf(db, month, now);
      let run = tl.saldoInicial;
      for (const day of tl.days.slice(0, lastDay)) run += day.cash;
      assert.equal(run, fetchCashOpeningBalance(db, nextMonth),
        `${month}: a linha acumulada tem que fechar no saldo medido`);
    }
  } finally {
    db.close();
  }
});

test('caixa acumulado do mês é a soma dos caixas do dia mais o saldo inicial', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO category_groups (id,name,is_income) VALUES (?,?,?)').run('g_income', 'Receitas', 1);
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_income', 'Salário', 'g_income');
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_invest', 'Investimentos', 'g_xfers');
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_loan', 'Empréstimo', 'acc_off');
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('abertura', 100000, 20260731, 'c_regular', 'acc_brl', null, 0, 0, null, null);
    insert.run('salario', 500000, 20260803, 'c_income', 'acc_brl', null, 0, 0, null, null);
    insert.run('compra', -20000, 20260804, 'c_regular', 'acc_brl', null, 0, 0, null, null);
    insert.run('entrada-emprestimo', 1500000, 20260805, null, 'acc_brl', null, 0, 0, 'saida-emprestimo', 'p_loan');
    insert.run('saida-emprestimo', -1500000, 20260805, null, 'acc_off', null, 0, 0, 'entrada-emprestimo', null);
    insert.run('devolucao-emprestimo', -500000, 20260806, null, 'acc_brl', null, 0, 0, 'entrada-devolucao', 'p_loan');
    insert.run('entrada-devolucao', 500000, 20260806, null, 'acc_off', null, 0, 0, 'devolucao-emprestimo', null);
    insert.run('aporte', -300000, 20260807, 'c_invest', 'acc_brl', null, 0, 0, null, null);

    const now = new Date(2026, 8, 1);
    const projection = _fetchMonthlyProjection(db, '2026-08', now);
    const tl = timelineOf(db, '2026-08', now);
    const somaDias = tl.days.reduce((sum, day) => sum + day.cash, 0);
    assert.equal(projection.total.net, 500000 - 20000, 'resultado = receita − despesa');
    assert.equal(projection.total.technical, 1500000 - 500000 - 300000,
      'empréstimo recebido, devolução e aporte compõem o técnico');
    assert.equal(somaDias, projection.total.net + projection.total.technical,
      'cada caixa do dia é resultado + transferências que cruzam o caixa');
    assert.equal(tl.saldoInicial + somaDias, fetchCashOpeningBalance(db, 20260901),
      'o acumulado do mês fecha no saldo medido do mês seguinte');
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: transação sem FK do mesmo favorecido não abate o agendado', () => {
  const db = makeMonthlyProjectionDb();
  try {
    const weekly = JSON.stringify({
      frequency: 'weekly', interval: 1, start: '2026-08-18',
      skipWeekend: false, endMode: 'never', patterns: [],
    });
    const action = JSON.stringify([{ field: 'category', op: 'set', value: 'c_regular' }]);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_same', 'Fornecedor', null);
    db.prepare(`
      INSERT INTO v_schedules
        (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run('same-payee', 'Cobrança semanal', -10000, 0, 20260818, weekly, 'acc_brl', 'p_same', 0, action);
    db.prepare(`
      INSERT INTO transactions
        (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run('paid-without-fk', -3000, 20260802, 'c_regular', 'acc_brl', null, 0, 0, null, 'p_same');

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    // O Actual não registra a transação como pagamento do agendamento (sem FK):
    // a ocorrência segue com o valor agendado.
    assert.deepEqual(projection.byDay.get(18), {
      income: 0, expense: 10000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 10000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
    assert.deepEqual(projection.byDay.get(25), {
      income: 0, expense: 10000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 10000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
    assert.equal(projection.forecast.expense, 60000);
    assert.equal(projection.actual.expense, 13000);
    assert.equal(projection.total.expense, 73000);
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection leva a ocorrência vencida para hoje, junto da de hoje', () => {
  const db = makeMonthlyProjectionDb();
  try {
    const action = JSON.stringify([{ field: 'category', op: 'set', value: 'c_regular' }]);
    const insert = db.prepare(`
      INSERT INTO v_schedules
        (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    // Sexta 31/07: o prazo útil é o próprio dia, então no domingo 02/08 está atrasada.
    insert.run('overdue', 'Vencida', -5000, 0, 20260731, null, 'acc_brl', 'p_overdue', 0, action);
    insert.run('today', 'Hoje', -7000, 0, 20260802, null, 'acc_brl', 'p_today', 0, action);

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    assert.deepEqual(projection.byDay.get(1), {
      income: 0, expense: 10000,
      actual: { income: 0, expense: 10000, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
    assert.deepEqual(projection.byDay.get(2), {
      income: 0, expense: 12000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 12000, refund: 0, estorno: 0, overdue: 5000, technical: 0 },
    });
    assert.equal(projection.forecast.expense, 52000);
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection em mês não corrente zera forecast e preserva actual', () => {
  const db = makeMonthlyProjectionDb();
  try {
    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 8, 1));
    assert.deepEqual(projection.forecast, { income: 0, expense: 0, technical: 0, net: 0 });
    assert.deepEqual(projection.total, projection.actual);
    assert.deepEqual(projection.byDay.get(1), {
      income: 0, expense: 10000,
      actual: { income: 0, expense: 10000, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
  } finally {
    db.close();
  }
});

// Mês futuro: nada aconteceu. A parcela já lançada em agosto é lançamento
// futuro e entra como previsto — somá-la como realizado daria gasto a um mês
// que não começou.
test('_fetchMonthlyProjection em mês futuro: sem realizado, com agendado e lançamento futuro', () => {
  const db = makeMonthlyProjectionDb();
  try {
    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 6, 20));
    assert.deepEqual(projection.actual, { income: 0, expense: 0, technical: 0, net: 0 });
    // Semanal: 1 (já lançada, vinculada), 8, 15, 22 e 29 de agosto. USD e
    // transferência entre contas do orçamento continuam fora; o Xfers externo
    // entra no caixa como técnico.
    assert.deepEqual(projection.forecast,
      { income: 0, expense: 50000, technical: -70000, net: -50000 });
    assert.deepEqual(projection.total, projection.forecast);
    assert.deepEqual(projection.byDay.get(1), {
      income: 0, expense: 10000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 10000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    }, 'a parcela lançada no dia 1 é previsto, e a ocorrência que ela paga não conta de novo');
    assert.equal(projection.scheduledBefore, 0, 'nada agendado entre hoje e o início do mês');
  } finally {
    db.close();
  }
});

// O saldo com que o mês futuro abre é o razão até a véspera MAIS o que os
// agendamentos ainda movem até lá. Lançamento futuro anterior ao mês já está
// no razão e não entra duas vezes; evento de julho não cai num dia de agosto.
test('_fetchMonthlyProjection em mês futuro: agendamento anterior ao mês soma em scheduledBefore', () => {
  const db = makeMonthlyProjectionDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run('julho', 'Conta de julho', -30000, 0, 20260725, null, 'acc_brl', 'p9', 0,
      JSON.stringify([{ field: 'category', op: 'set', value: 'c_regular' }]));
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run('parcela-julho', -5000, 20260728, 'c_regular', 'acc_brl', null, 0, 0, null);
    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 6, 20));
    assert.equal(projection.scheduledBefore, -30000);
    assert.equal(projection.forecast.expense, 50000, 'julho não vaza para os dias de agosto');
    assert.equal(projection.byDay.has(25), false);
    assert.equal(projection.byDay.has(28), false);
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection usa categoria canônica, limita realizado a hoje e não consome transação futura', () => {
  const db = makeMonthlyProjectionDb();
  try {
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden) VALUES (?,?,?,?)').run('g_income', 'Receitas', 1, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden) VALUES (?,?,?,?)').run('g_hidden', 'Oculto', 0, 1);
    db.prepare('INSERT INTO categories (id,name,cat_group,hidden) VALUES (?,?,?,?)').run('c_income', 'Salário', 'g_income', 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,hidden) VALUES (?,?,?,?)').run('c_hidden', 'Ajuste oculto', 'g_hidden', 0);
    db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('old-income', 'c_income');
    db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('old-hidden', 'c_hidden');
    db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('old-xfers', 'c_xfers');

    const insertTransaction = db.prepare(`
      INSERT INTO transactions
        (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    insertTransaction.run('mapped-income', 20000, 20260802, 'old-income', 'acc_brl', null, 0, 0, null, 'p_income');
    insertTransaction.run('mapped-hidden', -3000, 20260802, 'old-hidden', 'acc_brl', null, 0, 0, null, 'p_hidden');
    insertTransaction.run('mapped-xfers', -4000, 20260802, 'old-xfers', 'acc_brl', null, 0, 0, null, 'p_xfer');
    insertTransaction.run('future-linked', -9000, 20260820, 'c_regular', 'acc_brl', 'future-linked', 0, 0, null, 'p_future');

    const action = category => JSON.stringify([{ field: 'category', op: 'set', value: category }]);
    const insertSchedule = db.prepare(`
      INSERT INTO v_schedules
        (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    insertSchedule.run('future-linked', 'Lançamento futuro', -9000, 0, 20260820, null, 'acc_brl', 'p_future', 0, action('c_regular'));
    insertSchedule.run('mapped-schedule-xfer', 'Transferência mapeada', -88000, 0, 20260818, null, 'acc_brl', 'p_mapped_xfer', 0, action('old-xfers'));

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    assert.deepEqual(projection.actual,
      { income: 20000, expense: 13000, technical: -4000, net: 7000 });
    assert.equal(projection.forecast.expense, 49000);
    assert.deepEqual(projection.byDay.get(2), {
      income: 20000, expense: 3000,
      actual: { income: 20000, expense: 3000, refund: 0, estorno: 0, technical: -4000 },
      forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
    assert.deepEqual(projection.byDay.get(20), {
      income: 0, expense: 9000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 9000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    });
    assert.equal(projection.byDay.get(18).forecast.technical, -88000, 'categoria mapeada mantém o fluxo técnico');
    assert.equal(projection.byDay.get(18).forecast.expense, 0);
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection leva vencidos anteriores ao mês para hoje e exclui schedules off-budget', () => {
  const db = makeMonthlyProjectionDb();
  try {
    db.exec('DELETE FROM transactions; DELETE FROM v_schedules;');
    const action = JSON.stringify([{ field: 'category', op: 'set', value: 'c_regular' }]);
    const weekly = JSON.stringify({
      frequency: 'weekly', interval: 1, start: '2026-07-25',
      skipWeekend: false, endMode: 'never', patterns: [],
    });
    const insert = db.prepare(`
      INSERT INTO v_schedules
        (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    insert.run('one-shot-overdue', 'Vencida avulsa', -6000, 0, 20260730, null, 'acc_brl', 'p_one', 0, action);
    insert.run('weekly-overdue', 'Vencida recorrente', -2000, 0, 20260725, weekly, 'acc_brl', 'p_weekly', 0, action);
    insert.run('offbudget', 'Fora do orçamento', -99000, 0, 20260805, null, 'acc_off', 'p_off', 0, action);

    const projection = _fetchMonthlyProjection(db, '2026-08', new Date(2026, 7, 2));
    assert.equal(projection.forecast.expense, 18000);
    assert.equal(projection.byDay.has(1), false, 'vencido de mês anterior não vai para o dia 1');
    // A semanal vence aos sábados: a de 25/07 passou do prazo útil (27/07) e
    // vai para hoje, atrasada; a de 01/08 vai para o prazo útil, segunda 03/08.
    assert.deepEqual(projection.byDay.get(2), {
      income: 0, expense: 8000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 8000, refund: 0, estorno: 0, overdue: 8000, technical: 0 },
    });
    assert.deepEqual(projection.byDay.get(3).forecast,
      { income: 0, expense: 2000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
      'vencida no sábado não atrasa até o prazo útil');
    assert.equal(projection.byDay.has(5), false, 'schedule off-budget deve ser excluído');
    assert.equal(projection.byDay.get(8).forecast.expense, 2000);
    assert.equal(projection.byDay.get(15).forecast.expense, 2000);
    assert.equal(projection.byDay.get(22).forecast.expense, 2000);
    assert.equal(projection.byDay.get(29).forecast.expense, 2000);
  } finally {
    db.close();
  }
});

// ─── Calendário e Fluxo: reembolso, adiantamento e atraso (PLAN.md 2026-09-15) ──
// Casos: PIX de uma pessoa na categoria do
// plano de saúde (grupo de despesa) um dia antes do agendamento, e contas
// vencidas sem pagamento pintadas no dia do vencimento.

function makeSeptemberDb() {
  const db = makeMonthlyProjectionDb();
  db.exec('DELETE FROM transactions; DELETE FROM v_schedules;');
  db.prepare('INSERT INTO category_groups (id,name,is_income) VALUES (?,?,?)').run('g_income', 'Receitas', 1);
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_income', 'Salário', 'g_income');
  return db;
}

const setCategory = category => JSON.stringify([{ field: 'category', op: 'set', value: category }]);
const monthlyOn = start => JSON.stringify({
  frequency: 'monthly', interval: 1, start, skipWeekend: false, endMode: 'never', patterns: [],
});

function insertScheduleRow(db, { id, amount, nextDate, rule = null, category = 'c_regular', payee = null }) {
  db.prepare(`
    INSERT INTO v_schedules
      (id,name,_amount,completed,next_date,_date,_account,_payee,tombstone,_actions)
    VALUES (?,?,?,0,?,?,'acc_brl',?,0,?)
  `).run(id, id, amount, nextDate, rule, payee || 'p_' + id, setCategory(category));
}

function insertTxnRow(db, { id, amount, date, category = 'c_regular', schedule = null, payee = null }) {
  db.prepare(`
    INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
    VALUES (?,?,?,?,'acc_brl',?,0,0,NULL,?)
  `).run(id, amount, date, category, schedule, payee);
}

test('_fetchMonthlyProjection: crédito em categoria de despesa abate a despesa, não vira receita', () => {
  const db = makeSeptemberDb();
  try {
    insertTxnRow(db, { id: 'compras', amount: -90345, date: 20260914 });
    insertTxnRow(db, { id: 'reembolso', amount: 60000, date: 20260914 });
    insertTxnRow(db, { id: 'salario', amount: 500000, date: 20260905, category: 'c_income' });

    const projection = _fetchMonthlyProjection(db, '2026-09', new Date(2026, 8, 15));
    const day = projection.byDay.get(14);
    assert.deepEqual(day.actual, { income: 0, expense: 30345, refund: 60000, estorno: 0, technical: 0 });
    assert.equal(day.income - day.expense, -30345, 'o líquido do dia conta o reembolso');
    assert.deepEqual(projection.actual,
      { income: 500000, expense: 30345, technical: 0, net: 469655 });
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: dia só com reembolso fica com despesa líquida negativa e líquido positivo', () => {
  const db = makeSeptemberDb();
  try {
    insertTxnRow(db, { id: 'rateio', amount: 4654, date: 20260908 });
    const day = _fetchMonthlyProjection(db, '2026-09', new Date(2026, 8, 15)).byDay.get(8);
    assert.deepEqual(day.actual, { income: 0, expense: -4654, refund: 4654, estorno: 0, technical: 0 });
    assert.equal(day.income - day.expense, 4654);
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: agendamento pago um dia antes não volta como previsto', () => {
  const db = makeSeptemberDb();
  try {
    insertScheduleRow(db, { id: 'plano', amount: 60000, nextDate: 20260915, rule: monthlyOn('2026-04-15') });
    insertTxnRow(db, { id: 'pago-ago', amount: 60000, date: 20260815, schedule: 'plano' });
    insertTxnRow(db, { id: 'adiantado', amount: 60000, date: 20260914, schedule: 'plano' });

    for (const today of [14, 15]) {
      const projection = _fetchMonthlyProjection(db, '2026-09', new Date(2026, 8, today));
      assert.equal(projection.forecast.income + projection.forecast.expense, 0,
        `hoje=${today}: a ocorrência de 15/09 já foi paga em 14/09`);
      assert.equal(projection.byDay.get(15)?.forecast.refund ?? 0, 0);
    }
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: atrasado não pago sai do vencimento e vai para hoje, nos cinco regimes do mês', () => {
  const db = makeSeptemberDb();
  try {
    insertScheduleRow(db, { id: 'agua', amount: -60000, nextDate: 20260907, rule: monthlyOn('2026-01-07') });

    const regimes = [
      { now: new Date(2026, 8, 1), day: 7, overdue: 0 },
      { now: new Date(2026, 8, 15), day: 15, overdue: 60000 },
      { now: new Date(2026, 8, 25), day: 25, overdue: 60000 },
      { now: new Date(2026, 8, 30), day: 30, overdue: 60000 },
    ];
    for (const { now, day, overdue } of regimes) {
      const projection = _fetchMonthlyProjection(db, '2026-09', now);
      const days = [...projection.byDay.entries()].filter(([, d]) => d.forecast.expense !== 0);
      assert.deepEqual(days.map(([d]) => d), [day], `hoje=${now.getDate()}: previsto só no dia ${day}`);
      assert.deepEqual(projection.byDay.get(day).forecast,
        { income: 0, expense: 60000, refund: 0, estorno: 0, overdue, technical: 0 });
    }

    const closed = _fetchMonthlyProjection(db, '2026-09', new Date(2026, 9, 1));
    assert.deepEqual(closed.forecast, { income: 0, expense: 0, technical: 0, net: 0 },
      'mês fechado não tem previsto');
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: atrasado de mês anterior vai para hoje, não para o dia 1', () => {
  const db = makeSeptemberDb();
  try {
    insertScheduleRow(db, { id: 'avulsa', amount: -25000, nextDate: 20260820 });
    const projection = _fetchMonthlyProjection(db, '2026-09', new Date(2026, 8, 15));
    assert.equal(projection.byDay.has(1), false);
    assert.deepEqual(projection.byDay.get(15).forecast,
      { income: 0, expense: 25000, refund: 0, estorno: 0, overdue: 25000, technical: 0 });
  } finally {
    db.close();
  }
});

test('_fetchMonthlyProjection: agendamento positivo em categoria de despesa é reembolso previsto', () => {
  const db = makeSeptemberDb();
  try {
    insertScheduleRow(db, { id: 'recorrente', amount: 60000, nextDate: 20260920 });
    insertScheduleRow(db, { id: 'salario', amount: 500000, nextDate: 20260925, category: 'c_income' });

    const projection = _fetchMonthlyProjection(db, '2026-09', new Date(2026, 8, 15));
    assert.deepEqual(projection.byDay.get(20).forecast,
      { income: 0, expense: -60000, refund: 60000, estorno: 0, overdue: 0, technical: 0 });
    assert.deepEqual(projection.byDay.get(25).forecast,
      { income: 500000, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 });
    assert.deepEqual(projection.forecast,
      { income: 500000, expense: -60000, technical: 0, net: 560000 });
  } finally {
    db.close();
  }
});

// ─── Fluxo: linha do saldo medido e previsto da Projeção ─────────────────────
// O cenário sintético cobre empréstimo recebido e amortizado por transferência
// vinculada a conta off-budget, além de PIX em Xfers sem vínculo.

const { _buildDenseTimeline } = require('../actual/reports.js');

function makeCashLineDb() {
  const db = makeSeptemberDb();
  db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_loan', 'Empréstimo', 'acc_off');
  const insert = db.prepare(`
    INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
    VALUES (?,?,?,?,?,NULL,0,?,?,?)
  `);
  insert.run('abertura', 100000, 20260820, 'c_regular', 'acc_brl', 0, null, null);
  insert.run('emprestimo', 1000000, 20260901, null, 'acc_brl', 0, 'emprestimo-off', 'p_loan');
  insert.run('emprestimo-off', -1000000, 20260901, null, 'acc_off', 0, 'emprestimo', null);
  insert.run('pix-xfers', 50000, 20260905, 'c_xfers', 'acc_brl', 0, null, null);
  insert.run('rateio', 4654, 20260908, 'c_regular', 'acc_brl', 0, null, null);
  insert.run('compra', -20000, 20260910, 'c_regular', 'acc_brl', 0, null, null);
  insert.run('parcela', -30000, 20260912, null, 'acc_brl', 1, null, null);
  insert.run('parcela-juros', -10000, 20260912, 'c_regular', 'acc_brl', 0, null, null);
  insert.run('parcela-capital', -20000, 20260912, null, 'acc_brl', 0, 'capital-off', 'p_loan');
  insert.run('capital-off', 20000, 20260912, null, 'acc_off', 0, 'parcela-capital', null);
  insert.run('usd', -5000, 20260913, 'c_regular', 'acc_usd', 0, null, null);
  return db;
}

function timelineOf(db, month, now) {
  const projection = _fetchMonthlyProjection(db, month, now);
  const [year, monthNumber] = month.split('-').map(Number);
  return {
    ..._buildDenseTimeline([], month, projection.byDay, now),
    saldoInicial: fetchCashOpeningBalance(db, year * 10000 + monthNumber * 100 + 1),
  };
}

test('Fluxo: a linha é o saldo medido em todo dia passado, com empréstimo, Xfers, reembolso e split', () => {
  const db = makeCashLineDb();
  try {
    const tl = timelineOf(db, '2026-09', new Date(2026, 8, 15));
    let run = tl.saldoInicial;
    for (const day of tl.days.slice(0, 15)) {
      run += day.cash;
      assert.equal(run, fetchCashOpeningBalance(db, 20260900 + day.day + 1),
        `dia ${day.day}: a linha tem que ser o saldo medido`);
    }
    assert.equal(tl.days[0].actual.technical, 1000000, 'empréstimo recebido é transferência');
    assert.equal(tl.days[4].actual.technical, 50000, 'PIX em Xfers sem vínculo é transferência');
    assert.equal(tl.days[7].actual.technical, 0, 'reembolso já está em receita × despesa');
    assert.deepEqual(tl.days[11].actual, { income: 0, expense: 10000, refund: 0, estorno: 0, technical: -20000 },
      'juros da parcela é despesa; capital é transferência');
    assert.equal(tl.days[12].cash, 0, 'conta USD fica fora do perímetro');
  } finally {
    db.close();
  }
});

test('Fluxo: parcela lançada com data futura é prevista até cair, nos cinco regimes do mês', () => {
  const db = makeSeptemberDb();
  try {
    insertTxnRow(db, { id: 'pneus-3-3', amount: -61000, date: 20260920 });
    const regimes = [
      { now: new Date(2026, 8, 1), forecast: 61000, actual: 0 },
      { now: new Date(2026, 8, 15), forecast: 61000, actual: 0 },
      { now: new Date(2026, 8, 25), forecast: 0, actual: 61000 },
      { now: new Date(2026, 8, 30), forecast: 0, actual: 61000 },
      { now: new Date(2026, 9, 1), forecast: 0, actual: 61000 },
    ];
    for (const { now, forecast, actual } of regimes) {
      const day = _fetchMonthlyProjection(db, '2026-09', now).byDay.get(20);
      const label = `hoje=${now.toISOString().slice(0, 10)}`;
      assert.equal(day.forecast.expense, forecast, `${label}: previsto`);
      assert.equal(day.actual.expense, actual, `${label}: realizado`);
    }
  } finally {
    db.close();
  }
});

test('Fluxo: aporte agendado para conta off-budget move a linha, não a despesa', () => {
  const db = makeCashLineDb();
  try {
    insertScheduleRow(db, { id: 'aporte', amount: -30000, nextDate: 20260920, payee: 'p_loan' });
    const tl = timelineOf(db, '2026-09', new Date(2026, 8, 15));
    const day = tl.days[19];
    assert.deepEqual(day.forecast, { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: -30000 });
    assert.equal(day.cash, -30000);
    assert.equal(day.income - day.expense, 0, 'receita e despesa operacionais não mudam');
    assert.equal(day.cash, day.income - day.expense + day.forecast.technical,
      'o resultado do dia (caixa) desconta o aporte sem chamá-lo de despesa');
  } finally {
    db.close();
  }
});


// ─── fetchProjecaoCaixa ──────────────────────────────────────────────────────
// Datas fixas em 2026-08-01 (hoje) — a página não usa relógio real em teste.
function makeProjecaoCaixaDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (
      id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT, schedule TEXT,
      description TEXT, notes TEXT,
      starting_balance_flag INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT
    );
    CREATE TABLE v_schedules (
      id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0,
      next_date INTEGER, _date TEXT, _account TEXT, _payee TEXT,
      tombstone INTEGER DEFAULT 0, _actions TEXT,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT
    );
  `);
  db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)').run('acc_brl', 'Conta Corrente', 0, 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)').run('acc_brl_2', 'Conta Destino', 0, 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)').run('acc_usd', 'Cartão USD', 0, 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)').run('acc_off', 'Poupança externa', 1, 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)').run('acc_closed', 'Conta encerrada', 0, 1);
  db.prepare('INSERT INTO category_groups (id,name,is_income) VALUES (?,?,?)').run('g_regular', 'Moradia', 0);
  db.prepare('INSERT INTO category_groups (id,name,is_income) VALUES (?,?,?)').run('g_xfers', '🔄 Xfers', 0);
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_regular', 'Condomínio', 'g_regular');
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_xfers', 'Transferência', 'g_xfers');
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_invest', 'Investimentos', 'g_xfers');
  db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)').run('c_savings', 'Economias', 'g_xfers');
  db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_native', 'Conta destino', 'acc_brl');
  db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_to_brl', 'Outra conta corrente', 'acc_brl_2');
  db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_to_off', 'Investimentos externos', 'acc_off');
  db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)').run('p_regular', 'Condomínio LTDA', null);
  // Saldo atual da conta BRL: R$ 3.000,00. Contas USD/off-budget/encerrada não contam.
  db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
    .run('open-bal', 300000, 20260701, 'c_regular', 'acc_brl');
  db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
    .run('open-bal-usd', 900000, 20260701, 'c_regular', 'acc_usd');
  db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
    .run('open-bal-off', 900000, 20260701, 'c_regular', 'acc_off');
  db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
    .run('open-bal-closed', 900000, 20260701, 'c_regular', 'acc_closed');
  return db;
}

const _actionFor = (category) => JSON.stringify([{ field: 'category', op: 'set', value: category }]);

test('_fetchKnownCashTimeline: torna overdue efetivo hoje, mantém recorrência e inclui today+60', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const yearly = JSON.stringify({
      frequency: 'yearly', interval: 1, start: '2025-08-08', endMode: 'never', patterns: [],
    });
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('annual', 'Anuidade', -10000, 20250808, yearly,
      'acc_brl', 'p_regular', _actionFor('c_regular'));
    const insert = db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,notes)
      VALUES (?,?,?,?,?,?)
    `);
    insert.run('today-snapshot', -1000, 20260808, 'c_regular', 'acc_brl', 'Só no saldo');
    insert.run('independent', 20000, 20260809, 'c_regular', 'acc_brl', 'Fato independente');
    insert.run('day-60', -30000, 20261007, 'c_regular', 'acc_brl', 'Último dia');
    insert.run('day-61', -40000, 20261008, 'c_regular', 'acc_brl', 'Fora da janela');

    const { events } = _fetchKnownCashTimeline(db, {
      todayInt: 20260808,
      endInclusiveInt: 20261007,
    });

    assert.deepEqual(events.map(e => [e.kind, e.date, e.overdue]), [
      ['schedule', '2026-08-08', true],
      ['schedule', '2026-08-08', false],
      ['future-transaction', '2026-08-09', false],
      ['future-transaction', '2026-10-07', false],
    ]);
    assert.equal(events[0].originalDueDate, '2025-08-08');
    assert.equal(events[1].originalDueDate, '2026-08-08');
    assert.equal(events.some(e => e.id === 'today-snapshot'), false);
    assert.equal(events.some(e => e.id === 'day-61'), false);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: FK na data exata quita julho e mantém junho e agosto vencidos', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const monthly = JSON.stringify({
      frequency: 'monthly', interval: 1, start: '2026-06-05', endMode: 'never', patterns: [],
      skipWeekend: false, weekendSolveMode: 'after',
    });
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('monthly-overdue', 'Mensalidade', -50000, 20260605, monthly,
      'acc_brl', 'p_regular', _actionFor('c_regular'));
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule,notes)
      VALUES (?,?,?,?,?,?,?)
    `).run('paid-july', -50000, 20260705, 'c_regular', 'acc_brl',
      'monthly-overdue', 'Mensalidade julho');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 20));

    assert.deepEqual(result.map(e => [
      e.date, e.originalDueDate, e.overdue, e.name, e.cumulative,
    ]), [
      ['2026-08-20', '2026-06-05', true, 'Mensalidade', 200000],
      ['2026-08-20', '2026-08-05', true, 'Mensalidade', 150000],
      ['2026-09-05', '2026-09-05', false, 'Mensalidade', 100000],
      ['2026-10-05', '2026-10-05', false, 'Mensalidade', 50000],
    ]);
  } finally { db.close(); }
});

test('_fetchKnownCashTimeline: transação ligada substitui só a ocorrência correspondente', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('linked', 'Cobrança agendada', -50000, 20260820, null,
      'acc_brl', 'p_regular', _actionFor('c_regular'));
    const insert = db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule,notes)
      VALUES (?,?,?,?,?,?,?)
    `);
    insert.run('replacement', -50000, 20260820, 'c_regular', 'acc_brl', 'linked', 'Cobrança lançada');
    insert.run('independent', -7000, 20260820, 'c_regular', 'acc_brl', null, 'Outro fato');

    const { events } = _fetchKnownCashTimeline(db, {
      todayInt: 20260808,
      endInclusiveInt: 20261007,
    });

    assert.deepEqual(events.map(e => [e.id, e.kind, e.scheduleId]), [
      ['replacement', 'future-transaction', 'linked'],
      ['independent', 'future-transaction', null],
    ]);
  } finally { db.close(); }
});

test('_fetchKnownCashTimeline: replacement sem categoria visível herda a categoria do schedule pareado', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('linked-category', 'Condomínio agendado', -50000, 20260820, null,
      'acc_brl', 'p_regular', _actionFor('c_regular'));
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule,notes)
      VALUES (?,?,?,?,?,?,?)
    `).run('replacement-no-category', -52000, 20260822, null, 'acc_brl',
      'linked-category', 'Cobrança lançada sem categoria');

    const { events } = _fetchKnownCashTimeline(db, {
      todayInt: 20260808,
      endInclusiveInt: 20260831,
    });

    assert.equal(events.length, 1, 'a transação concreta continua substituindo a ocorrência');
    assert.deepEqual({
      catId: events[0].catId,
      category: events[0].category,
      group: events[0].group,
    }, {
      catId: 'c_regular',
      category: 'Condomínio',
      group: 'Moradia',
    });
  } finally { db.close(); }
});

// Production mutation caught: replacement keyed by schedule+exact transaction
// date stacks a moved linked transaction on top of its original occurrence.
test('_fetchKnownCashTimeline: transação ligada movida substitui só a ocorrência relevante', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const monthly = JSON.stringify({
      frequency: 'monthly', interval: 1, start: '2026-08-20',
      endMode: 'never', patterns: [],
    });
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('linked-moved', 'Cobrança mensal', -50000, 20260820, monthly,
      'acc_brl', 'p_regular', _actionFor('c_regular'));
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule,notes)
      VALUES (?,?,?,?,?,?,?)
    `).run('replacement-moved', -52000, 20260822, 'c_regular', 'acc_brl',
      'linked-moved', 'Cobrança movida');

    const { events } = _fetchKnownCashTimeline(db, {
      todayInt: 20260808,
      endInclusiveInt: 20260930,
    });

    assert.deepEqual(events.map(e => [e.id, e.kind, e.date, e.scheduleId]), [
      ['replacement-moved', 'future-transaction', '2026-08-22', 'linked-moved'],
      ['linked-moved', 'schedule', '2026-09-20', 'linked-moved'],
    ]);
  } finally { db.close(); }
});

// Production mutation caught: omitting starting_balance_flag from the canonical
// future query turns an account-opening position into forecast cash flow.
test('_fetchKnownCashTimeline: saldo inicial futuro não vira evento de caixa', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO transactions
        (id,amount,date,category,acct,notes,starting_balance_flag)
      VALUES (?,?,?,?,?,?,?)
    `).run('future-opening-balance', 250000, 20260809, 'c_regular', 'acc_brl',
      'Saldo inicial', 1);

    const { events } = _fetchKnownCashTimeline(db, {
      todayInt: 20260808,
      endInclusiveInt: 20261007,
    });

    assert.deepEqual(events, []);
  } finally { db.close(); }
});

test('_fetchKnownCashTimeline: aplica o perímetro de caixa e preserva aportes configurados', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const insertTxn = db.prepare(`
      INSERT INTO transactions
        (id,amount,date,category,acct,description,notes,tombstone,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    insertTxn.run('internal', -10000, 20260809, 'c_regular', 'acc_brl', 'p_to_brl', '', 0, 0, 'peer');
    insertTxn.run('investment', -20000, 20260810, 'c_invest', 'acc_brl', 'p_to_off', '', 0, 0, 'peer');
    insertTxn.run('off-source', -30000, 20260811, 'c_regular', 'acc_off', 'p_regular', '', 0, 0, null);
    insertTxn.run('usd-source', -40000, 20260812, 'c_regular', 'acc_usd', 'p_regular', '', 0, 0, null);
    insertTxn.run('closed-source', -50000, 20260813, 'c_regular', 'acc_closed', 'p_regular', '', 0, 0, null);
    insertTxn.run('technical-xfer', -60000, 20260814, 'c_xfers', 'acc_brl', 'p_regular', '', 0, 0, null);
    insertTxn.run('tombstone', -70000, 20260815, 'c_regular', 'acc_brl', 'p_regular', '', 1, 0, null);
    insertTxn.run('parent', -80000, 20260816, 'c_regular', 'acc_brl', 'p_regular', '', 0, 1, null);

    const insertSchedule = db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `);
    insertSchedule.run('reserve-schedule', 'Aporte reserva', -90000, 20260817, null,
      'acc_brl', 'p_regular', _actionFor('c_savings'));
    insertSchedule.run('closed-schedule', 'Fonte encerrada', -100000, 20260818, null,
      'acc_closed', 'p_regular', _actionFor('c_regular'));

    const { events } = _fetchKnownCashTimeline(db, {
      todayInt: 20260808,
      endInclusiveInt: 20261007,
    });

    assert.deepEqual(events.map(e => e.id), ['investment', 'technical-xfer', 'reserve-schedule']);
    assert.equal(events[0].amount, -20000, 'saída on-budget → off-budget entra uma vez');
    assert.equal(events[0].category, 'Investimentos');
    assert.equal(events[1].amount, -60000);
    assert.equal(events[1].transfer, true);
    assert.equal(events[2].category, 'Economias');
  } finally { db.close(); }
});

test('fetchKnownCashEvents expõe a janela inclusiva; fetchProjecaoCaixa (via _buildProjecao) aplica receitas antes de despesas', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const insert = db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,notes)
      VALUES (?,?,?,?,?,?)
    `);
    insert.run('income', 50000, 20260809, 'c_regular', 'acc_brl', 'Receita');
    insert.run('expense', -20000, 20260809, 'c_regular', 'acc_brl', 'Despesa');

    // fetchKnownCashEvents é a linha do tempo crua (_fetchKnownCashTimeline),
    // um building block sem tela própria — continua despesa-antes-de-receita,
    // e nada aqui pede pra mudar isso.
    const events = fetchKnownCashEvents(60, db, new Date(2026, 7, 8));
    assert.deepEqual(events.map(e => e.id), ['expense', 'income']);

    // fetchProjecaoCaixa alimenta telas de agenda (Dashboard "Próximos 15 dias",
    // Projeção "60 dias") e passa pela mesma ordenação que _buildProjecao —
    // receita primeiro no empate.
    const projection = fetchProjecaoCaixa(60, db, new Date(2026, 7, 8));
    assert.deepEqual(projection.map(e => [e.id, e.cumulative]), [
      ['income', 350000],
      ['expense', 330000],
    ]);
  } finally { db.close(); }
});

test('fetchCashOpeningBalance: soma só as contas on-budget em BRL não encerradas', () => {
  const db = makeProjecaoCaixaDb();
  try {
    assert.equal(fetchCashOpeningBalance(db), 300000);
  } finally { db.close(); }
});

test('fetchCashOpeningBalance: asOfExclusive corta mês corrente e datas futuras da âncora', () => {
  const db = makeProjecaoCaixaDb();
  try {
    // Realizado no mês corrente (ago) + parcela pós-datada (set): sem corte, ambos
    // entram na âncora — e o forecast mensal os projeta de novo (dupla contagem).
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('ago-realizado', -20000, 20260805, 'c_regular', 'acc_brl');
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('set-parcela', -61000, 20260916, 'c_regular', 'acc_brl');

    assert.equal(fetchCashOpeningBalance(db), 300000 - 20000 - 61000,
      'sem corte: saldo vivo, tudo somado');
    assert.equal(fetchCashOpeningBalance(db, 20260801), 300000,
      'corte no 1º do mês: só o que fechou antes do mês corrente');
  } finally { db.close(); }
});

// ── fetchCashBalanceHistory ──────────────────────────────────────────────────

test('fetchCashBalanceHistory: cada ponto é o FECHAMENTO do mês, não a abertura', () => {
  const db = makeProjecaoCaixaDb();
  try {
    // Saldo de abertura de 300000 em 01/07. Um saque em julho e outro em agosto.
    const insert = db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)');
    insert.run('jul-saque', -50000, 20260715, 'c_regular', 'acc_brl');
    insert.run('ago-saque', -20000, 20260805, 'c_regular', 'acc_brl');

    const serie = fetchCashBalanceHistory(3, '2026-07', db);
    assert.deepEqual(serie.map(r => r.month), ['2026-05', '2026-06', '2026-07']);
    assert.deepEqual(serie.map(r => r.label), ['Mai/26', 'Jun/26', 'Jul/26']);
    assert.deepEqual(serie.map(r => r.saldo), [
      0,               // mai: nada lançado ainda
      0,               // jun: idem — a abertura só entra em 01/07
      300000 - 50000,  // jul: fecha JÁ com o saque do dia 15
    ], 'o corte é exclusivo no 1º do mês SEGUINTE; um corte no 1º do próprio mês '
     + 'daria a abertura e o saque de julho cairia no ponto de agosto');

    assert.ok(!serie.some(r => r.saldo === 300000 - 50000 - 20000),
      'o saque de agosto está fora da janela e não pode aparecer em nenhum ponto');
  } finally { db.close(); }
});

test('fetchHistoricoCompleto + fetchCashBalanceHistory: 13 leituras de caixa para 12 meses, mesmos valores', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const insert = db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)');
    insert.run('jul-saque', -50000, 20260715, 'c_regular', 'acc_brl');
    insert.run('ago-saque', -20000, 20260805, 'c_regular', 'acc_brl');

    // SQL de UMA leitura de caixa, para contar só as dela no total.
    const sqls = [];
    const spy = new Proxy(db, { get(target, key) {
      if (key === 'prepare') return (sql) => { sqls.push(sql); return target.prepare(sql); };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    fetchCashOpeningBalance(spy, 20260801);
    const readSql = sqls[0];
    const preparesPerRead = sqls.filter(sql => sql === readSql).length;
    sqls.length = 0;

    const { cashClosings } = fetchHistoricoCompleto(12, '2026-07', spy);
    const serie = fetchCashBalanceHistory(12, '2026-07', spy, { closings: cashClosings });
    const reads = sqls.filter(sql => sql === readSql).length;
    assert.equal(reads, 13 * preparesPerRead, 'grade + série leem cada corte uma única vez');
    assert.equal(cashClosings.size, 13, '12 meses = 13 cortes distintos');

    // Valores idênticos aos de leituras independentes.
    const solo = fetchCashBalanceHistory(12, '2026-07', db);
    assert.deepEqual(serie, solo);
  } finally { db.close(); }
});

test('fetchHistoricoCompleto: relatório que falha com caixa medido mantém o mês e não inventa totais', () => {
  const db = makeProjecaoCaixaDb();
  const insights = require('../actual/insights.js');
  const original = insights.fetchMonthlySpendingReport;
  // Despesa real de R$ 500 em junho, fora da abertura de julho. O relatório
  // desse mês falha, mas o caixa medido prova que o mês existiu.
  db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
    .run('jun-despesa', -50000, 20260615, 'c_regular', 'acc_brl');
  insights.fetchMonthlySpendingReport = (month) => {
    if (month === '2026-06') throw new Error('relatório indisponível');
    return null;
  };
  try {
    const { grade } = fetchHistoricoCompleto(2, '2026-06', db);
    assert.deepEqual(grade.months.map(m => m.month), ['2026-06'],
      'o mês medido continua na série apesar do relatório ausente');
    assert.equal(grade.months[0].receita, null);
    assert.equal(grade.months[0].despesa, null, 'R$ 500 de despesa real não podem virar zero');
    assert.equal(grade.months[0].saldo, null);
    assert.equal(grade.months[0].transferencias, null,
      'a variação de caixa não vira transferência quando o relatório não foi lido');
  } finally {
    insights.fetchMonthlySpendingReport = original;
    db.close();
  }
});

test('fetchCashBalanceHistory: mesma janela de _lastNMonths, o que casa com fetchHistorico', () => {
  const db = makeProjecaoCaixaDb();
  try {
    for (const { n, anchor } of [
      { n: 6, anchor: '2026-07' },
      { n: 3, anchor: '2026-02' },
      { n: 1, anchor: '2026-07' },
    ]) {
      assert.deepEqual(
        fetchCashBalanceHistory(n, anchor, db).map(r => r.month),
        _lastNMonths(n, anchor),
        `janela divergente para (${n}, ${anchor}) — os cards da seção "Histórico" `
        + 'falariam de períodos diferentes sob um rótulo só');
    }
  } finally { db.close(); }
});

// A emenda entre as duas páginas: o último ponto desta série é exatamente o
// número com que daemon/pagedata.js ancora a Projeção (`saldoBase`). Se este
// teste falhar, o "Saldo acumulado" de Relatórios e o "Saldo acumulado
// projetado" da Projeção passam a discordar no ponto em que se encontram.
test('fetchCashBalanceHistory: o último ponto É o saldoBase que ancora a Projeção', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('jul-saque', -50000, 20260715, 'c_regular', 'acc_brl');

    const serie = fetchCashBalanceHistory(6, '2026-07', db);
    const ultimo = serie[serie.length - 1];
    assert.equal(ultimo.month, '2026-07');
    // Corte no 1º de agosto = o que pagedata.js passa como saldoBase quando o
    // mês corrente é agosto e o último mês fechado é julho.
    assert.equal(ultimo.saldo, fetchCashOpeningBalance(db, 20260801));
  } finally { db.close(); }
});

test('fetchCashBalanceHistory: herda o perímetro on-budget BRL (USD, off-budget e encerrada fora)', () => {
  const db = makeProjecaoCaixaDb();
  try {
    // A fixture já lança 900000 em cada uma das três contas fora do perímetro.
    const serie = fetchCashBalanceHistory(1, '2026-07', db);
    assert.equal(serie[0].saldo, 300000,
      'saldo contaminado por conta USD, off-budget ou encerrada — o perímetro '
      + 'tem que ser o mesmo do saldoBase do forecast e do saldoInicial da timeline');
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: transação futura já lançada é evento, não parte do saldo', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`INSERT INTO transactions (id,amount,date,category,acct,notes)
                VALUES (?,?,?,?,?,?)`)
      .run('parcela', -61000, 20260816, 'c_regular', 'acc_brl', 'Troca de pneus 2/3');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.equal(result.length, 1);
    assert.equal(result[0].name, 'Troca de pneus 2/3');
    assert.equal(result[0].amount, -61000);
    assert.equal(result[0].category, 'Condomínio', 'categoria vem de t.category, não de _actions');
    assert.equal(result[0].cumulative, 300000 - 61000,
      'âncora = saldo de hoje (sem a parcela) e a parcela desce como evento');
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: devolve a conta do lançamento futuro e do agendamento', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,notes) VALUES (?,?,?,?,?,?)')
      .run('parcela-conta', -61000, 20260816, 'c_regular', 'acc_brl_2', 'Parcela sintética');
    db.prepare(`INSERT INTO v_schedules (id,name,_amount,next_date,_account,_actions)
                VALUES (?,?,?,?,?,?)`)
      .run('sched-1', 'Aluguel sintético', -150000, 20260820, 'acc_brl', _actionFor('c_regular'));
    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    const byId = Object.fromEntries(result.map(row => [row.id, row.accountName]));
    assert.deepEqual(byId, {
      'parcela-conta': 'Conta Destino',
      'sched-1': 'Conta Corrente',
    });
  } finally { db.close(); }
});

test('_buildProjecao: linha de evento sem conta sai com accountName null, sem inventar uma', () => {
  const [row] = _buildProjecao([
    { id: 'ft', kind: 'future-transaction', date: '2026-08-16', name: 'Parcela', amount: -100 },
  ]);
  assert.equal(row.accountName, null);
});

test('fetchProjecaoCaixa: parcela de cartão já lançada leva o parcelamento; agendamento não', () => {
  const { importedPayload } = require('./_pluggy-import.js');
  const db = makeProjecaoCaixaDb();
  try {
    db.exec('ALTER TABLE transactions ADD COLUMN raw_synced_data TEXT');
    const insert = db.prepare(`INSERT INTO transactions (id,amount,date,category,acct,notes,raw_synced_data)
                               VALUES (?,?,?,?,?,?,?)`);
    for (const number of [1, 2, 3]) {
      insert.run('parcela-' + number, -20000, 20260710 + (number - 1) * 100, 'c_regular', 'acc_brl', 'Notebook',
        JSON.stringify(importedPayload({ id: 'pluggy-' + number, date: '2026-07-10T03:00:00.000Z',
          description: `LOJA EXEMPLO ${number}/3`, amount: 200, type: 'DEBIT', creditCardMetadata: {
            installmentNumber: number, totalInstallments: 3, purchaseDate: '2026-07-10T03:00:00.000Z', cardNumber: '1234' } })));
    }
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,notes) VALUES (?,?,?,?,?,?)')
      .run('avulsa', -5000, 20260815, 'c_regular', 'acc_brl', 'Sem parcela');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    const parcela = result.find(p => p.id === 'parcela-2');
    assert.equal(parcela.installment.number, 2);
    assert.equal(parcela.installment.total, 3);
    assert.equal(parcela.installment.linkState, 'complete');
    assert.equal('raw_synced_data' in parcela, false);
    assert.equal(result.find(p => p.id === 'avulsa').installment, undefined);
    // Parcela 1 já passou: está na âncora, não na lista.
    assert.equal(parcela.cumulative, 300000 - 20000 - 20000, 'o parcelamento não mexe no acumulado');
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: transação futura fora da janela não aparece nem na âncora', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('longe', -61000, 20261201, 'c_regular', 'acc_brl');

    assert.deepEqual(fetchProjecaoCaixa(60, db, new Date(2026, 7, 1)), []);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: Xfers externo entra; USD/off-budget/interna ficam fora', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('fut-xfer', -10000, 20260816, 'c_xfers', 'acc_brl');
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('fut-usd', -10000, 20260816, 'c_regular', 'acc_usd');
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)')
      .run('fut-off', -10000, 20260816, 'c_regular', 'acc_off');
    db.prepare(`INSERT INTO transactions (id,amount,date,category,acct,description,transferred_id)
                VALUES (?,?,?,?,?,?,?)`)
      .run('fut-nativa', -10000, 20260816, 'c_regular', 'acc_brl', 'p_native', 'outra-ponta');

    assert.deepEqual(fetchProjecaoCaixa(60, db, new Date(2026, 7, 1))
      .map(row => [row.id, row.amount, row.cumulative]), [['fut-xfer', -10000, 290000]]);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: FK futura quita só a própria ocorrência', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s1', 'Condomínio', -50000, 20260810, monthly, 'acc_brl', 'p_regular', _actionFor('c_regular'));
    db.prepare(`INSERT INTO transactions (id,amount,date,category,acct,schedule)
                VALUES (?,?,?,?,?,?)`)
      .run('ja-lancada', -50000, 20260910, 'c_regular', 'acc_brl', 's1');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.deepEqual(result.map(r => [r.date, r.kind, r.cumulative]), [
      ['2026-08-10', 'schedule', 250000],
      ['2026-09-10', 'future-transaction', 200000],
    ]);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: acumulado começa do saldo real das contas on-budget BRL', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s1', 'Condomínio', -50000, 20260810, null, 'acc_brl', 'p_regular', _actionFor('c_regular'));

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.equal(result.length, 1);
    assert.equal(result[0].cumulative, 300000 - 50000, 'saldo de R$3000 menos a despesa agendada');
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: exclui agendamento em conta USD', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-usd', 'Assinatura USD', -5000, 20260810, null, 'acc_usd', 'p_regular', _actionFor('c_regular'));

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.deepEqual(result, []);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: exclui agendamento em conta off-budget', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-off', 'Aporte externo', -5000, 20260810, null, 'acc_off', 'p_regular', _actionFor('c_regular'));

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.deepEqual(result, []);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: exclui agendamento cujo payee é transferência nativa (dupla contagem com o saldo)', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-native', 'Fatura do cartão', -90000, 20260810, null, 'acc_brl', 'p_native', _actionFor('c_regular'));

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.deepEqual(result, []);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: agendamento externo em Xfers reduz o caixa', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-xfer', 'Aporte Investimentos', -70000, 20260810, null, 'acc_brl', 'p_regular', _actionFor('c_xfers'));

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.deepEqual(result.map(row => [row.id, row.amount, row.cumulative]),
      [['s-xfer', -70000, 230000]]);
  } finally { db.close(); }
});

// ── Pagamento sem vínculo ────────────────────────────────────────────────────
// Fixture sintético: R$ 700 pagos em 01/08 dos R$ 2.600 devidos em 31/08, sem FK.
// O Actual não registra isso como pagamento do agendamento, então a ocorrência
// segue cheia (decisão de 02/10/2026: nada de inferir adiantamento por favorecido).

/** @param {object} db */
function _domesticaSchedule(db) {
  db.prepare(`
    INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
    VALUES (?,?,?,?,?,?,?,?)
  `).run('s-dom', 'Doméstica', -260000, 20260831,
    JSON.stringify({ frequency: 'monthly', interval: 1, patterns: [{ value: -1, type: 'day' }] }),
    'acc_brl', 'p_regular', _actionFor('c_regular'));
}

test('fetchProjecaoCaixa: pagamento sem FK não abate nem quita a ocorrência', () => {
  const db = makeProjecaoCaixaDb();
  try {
    _domesticaSchedule(db);
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,description,notes) VALUES (?,?,?,?,?,?,?)
    `).run('adiant', -70000, 20260801, 'c_regular', 'acc_brl', 'p_regular', 'Adiantamento');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    const ago = result.find(r => r.date === '2026-08-31');
    assert.equal(ago.amount, -260000, 'a ocorrência de agosto vale o agendado no Actual');
    assert.equal(ago.cumulative, 300000 - 70000 - 260000);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: exclui ocorrência já paga (transação com FK perto do next_date)', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-paid', 'Condomínio', -50000, 20260805, null, 'acc_brl', 'p_regular', _actionFor('c_regular'));
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule,notes) VALUES (?,?,?,?,?,?,?)
    `).run('paid-tx', -50000, 20260805, 'c_regular', 'acc_brl', 's-paid', 'Condomínio ago');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    // A ocorrência sai (virou transação), mas a transação é pós-datada: com a âncora
    // cortada em hoje ela não está no saldo, então tem que entrar como evento — uma
    // vez só, vinda da transação e não do agendamento.
    assert.equal(result.length, 1);
    assert.equal(result[0].name, 'Condomínio ago', 'o evento é a transação, não a ocorrência');
    assert.equal(result[0].cumulative, 300000 - 50000);
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: FK adiantada além de 2 dias não quita — o Actual mantém em aberto', () => {
  const db = makeProjecaoCaixaDb();
  try {
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-paid', 'Condomínio', -50000, 20260805, null, 'acc_brl', 'p_regular', _actionFor('c_regular'));
    // FK 8 dias antes do vencimento: o Actual só aceita a partir de 03/08
    // (next_date − 2), então o agendamento continua em aberto lá — e aqui.
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule) VALUES (?,?,?,?,?,?)
    `).run('paid-tx', -50000, 20260728, 'c_regular', 'acc_brl', 's-paid');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.deepEqual(result.map(r => r.date), ['2026-08-05']);
    assert.equal(fetchCashOpeningBalance(db, 20260802), 300000 - 50000, 'a transação está na âncora');
  } finally { db.close(); }
});

test('fetchProjecaoCaixa: mantém ocorrências futuras de um schedule cuja 1ª parcela já foi paga', () => {
  const db = makeProjecaoCaixaDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    db.prepare(`
      INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('s-monthly', 'Condomínio', -50000, 20260805, monthly, 'acc_brl', 'p_regular', _actionFor('c_regular'));
    // Parcela de agosto já lançada, mas pós-datada: fora da âncora, entra como evento.
    db.prepare(`
      INSERT INTO transactions (id,amount,date,category,acct,schedule) VALUES (?,?,?,?,?,?)
    `).run('paid-tx', -50000, 20260805, 'c_regular', 'acc_brl', 's-monthly');

    const result = fetchProjecaoCaixa(60, db, new Date(2026, 7, 1));
    assert.equal(result.length, 2, 'a de agosto vem da transação; a de setembro segue pendente');
    assert.deepEqual(result.map(r => r.date), ['2026-08-05', '2026-09-05']);
    assert.equal(result[1].cumulative, 300000 - 50000 - 50000);
  } finally { db.close(); }
});


// ─── fetchOffBudgetProjectionInputs ──────────────────────────────────────────
// Insumos MEDIDOS da projeção de patrimônio. Cada asserção aqui corresponde a
// uma forma de o número sair errado sem nada avisando — não a um caminho feliz.
function makeOffBudgetDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, acct TEXT,
      starting_balance_flag INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT,
      financial_id TEXT
    );
  `);
  const acct = db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)');
  acct.run('off_casa',   'Casa',            1, 0);
  acct.run('off_fin',    'Dívida Imóvel',   1, 0);
  acct.run('off_novo',   'Empréstimo Novo', 1, 0);
  acct.run('off_inv',    'Investimentos',   1, 0);
  acct.run('off_usd',    'Corretora USD',   1, 0);
  acct.run('off_closed', 'Consórcio',       1, 1);
  acct.run('on_cc',      'Conta Corrente',  0, 0);

  const tx = db.prepare(`INSERT INTO transactions
    (id,amount,date,acct,starting_balance_flag,isParent,transferred_id)
    VALUES (?,?,?,?,?,?,?)`);
  //                id            amount     date       acct        sb parent xfer
  tx.run('sb_casa',            100000000, 20251231, 'off_casa',   1, 0, null);
  tx.run('sb_fin',            -50000000, 20251231, 'off_fin',     1, 0, null);
  tx.run('sb_usd',              90000000, 20251231, 'off_usd',    1, 0, null);
  tx.run('sb_closed',           70000000, 20251231, 'off_closed', 1, 0, null);
  tx.run('sb_on',               30000000, 20251231, 'on_cc',      1, 0, null);
  // Amortização mensal: mediana 2000 (a de fevereiro é o outlier).
  tx.run('amort_jan',               2000, 20260115, 'off_fin',    0, 0, null);
  tx.run('amort_fev',               3000, 20260215, 'off_fin',    0, 0, null);
  tx.run('amort_mar',               2000, 20260315, 'off_fin',    0, 0, null);
  // Empréstimo contratado DENTRO da janela histórica.
  tx.run('sb_novo',            -30000000, 20260201, 'off_novo',   1, 0, null);
  // Aporte (transferência) + rendimento (intrínseco) na mesma conta.
  tx.run('aporte_mar',              50000, 20260310, 'off_inv',    0, 0, 'peer');
  tx.run('rendim_mar',                100, 20260331, 'off_inv',    0, 0, null);
  // Split: o pai carrega o total, os filhos a decomposição.
  tx.run('split_pai',                 900, 20260320, 'off_casa',   0, 1, null);
  tx.run('split_f1',                  600, 20260320, 'off_casa',   0, 0, null);
  tx.run('split_f2',                  300, 20260320, 'off_casa',   0, 0, null);
  // Depois da âncora: não pode entrar em nada.
  tx.run('depois',              99900000, 20260405, 'off_fin',    0, 0, null);
  return db;
}

const OFF_HIST = [202601, 202602, 202603];

test('fetchOffBudgetProjectionInputs: âncora soma só off-budget BRL aberta, com corte exclusivo', () => {
  const db = makeOffBudgetDb();
  try {
    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    const byName = Object.fromEntries(r.accounts.map(a => [a.name, a]));
    assert.deepEqual(Object.keys(byName).sort(),
      ['Casa', 'Dívida Imóvel', 'Empréstimo Novo', 'Investimentos'],
      'USD, conta fechada e on-budget ficam fora do perímetro');
    // Casa: 100.000,00 + os DOIS FILHOS do split (900), nunca o pai também.
    assert.equal(byName['Casa'].balance, 100000000 + 900);
    // Financiamento: saldo inicial + amortizações, sem o lançamento de 05/04.
    assert.equal(byName['Dívida Imóvel'].balance, -50000000 + 2000 + 3000 + 2000);
    assert.equal(byName['Empréstimo Novo'].balance, -30000000);
    assert.equal(byName['Investimentos'].balance, 50000 + 100);
    assert.equal(r.anchor,
      byName['Casa'].balance + byName['Dívida Imóvel'].balance
      + byName['Empréstimo Novo'].balance + byName['Investimentos'].balance);
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: drift é a mediana do delta intrínseco, somada por conta', () => {
  const db = makeOffBudgetDb();
  try {
    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    const byName = Object.fromEntries(r.accounts.map(a => [a.name, a]));
    // Mediana de [2000,3000,2000] — a média daria 2333 e projetaria o outlier.
    assert.equal(byName['Dívida Imóvel'].drift, 2000);
    // Casa só teve o split em março: mediana de [0,0,900].
    assert.equal(byName['Casa'].drift, 0);
    // Investimentos nasceu em março e só tem o rendimento daquele mês.
    assert.equal(byName['Investimentos'].drift, 100);
    // A mediana do TOTAL mês a mês seria 3000 (jan 2000, fev 3000, mar 3000) —
    // é a soma por conta que dá 2100, e a diferença é a razão de a agregação vir
    // depois da mediana, nunca antes.
    assert.equal(r.drift, 2100, 'soma das medianas POR CONTA, não mediana do total');
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: transferência não vira drift — aporte move, não rende', () => {
  const db = makeOffBudgetDb();
  try {
    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    const inv = r.accounts.find(a => a.name === 'Investimentos');
    // O aporte de 50.000 está no SALDO mas fora do delta: só o rendimento de
    // 100 é intrínseco. Se a transferência entrasse, a deriva seria 50.100 — o
    // app diria que a conta RENDE o que ela apenas RECEBEU.
    assert.equal(inv.balance, 50100);
    assert.equal(inv.drift, 100);
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: saldo inicial entra na âncora e NUNCA no drift', () => {
  const db = makeOffBudgetDb();
  try {
    // Janela de dois meses em que o saldo inicial do empréstimo é metade das
    // observações: aqui a mediana sozinha não salvaria (devolveria −15.000.000),
    // e é exatamente por isso que o filtro é explícito.
    const r = fetchOffBudgetProjectionInputs(20260401, [202602, 202603], db);
    const novo = r.accounts.find(a => a.name === 'Empréstimo Novo');
    assert.equal(novo.balance, -30000000, 'a dívida existe no saldo');
    assert.equal(novo.drift, 0, 'mas contratar um empréstimo não é deriva mensal');
  } finally { db.close(); }
});

// Mesma regra de `_buildCatData` (actual/forecast.js): a mediana começa na
// PRIMEIRA transação da conta. O orçamento deste projeto nasceu em dez/2025 e a
// janela histórica são 12 meses — os meses anteriores devolvem delta zero não
// porque nada aconteceu, mas porque a conta ainda não existia no razão. Sem o
// corte, esses zeros artificiais afundam a mediana: a
// amortização estimada do financiamento sai menor que a verdadeira.
test('fetchOffBudgetProjectionInputs: a mediana começa na 1ª transação da conta', () => {
  const db = makeOffBudgetDb();
  try {
    // Janela de 5 meses: 2025-11 e 2025-12 são anteriores às amortizações, e
    // 2025-11 é anterior à própria existência do lançamento mais antigo.
    const r = fetchOffBudgetProjectionInputs(20260401, [202511, 202512, 202601, 202602, 202603], db);
    const fin = r.accounts.find(a => a.name === 'Dívida Imóvel');
    // Ativa desde 31/12/2025 (saldo inicial) ⇒ janela [dez=0, jan=2000,
    // fev=3000, mar=2000] ⇒ mediana 2000. Sem o corte seriam cinco valores
    // começando em dois zeros e a mediana cairia para 2000... ou menos, com
    // janela maior. O teste do drift negativo abaixo tranca o caso extremo.
    assert.equal(fin.drift, 2000);

    // A conta nascida DENTRO da janela não herda os meses anteriores a ela.
    const novo = r.accounts.find(a => a.name === 'Empréstimo Novo');
    assert.equal(novo.drift, 0, 'só tem o saldo inicial, que não é deriva');
  } finally { db.close(); }
});

// O caso que o corte existe para impedir: conta com movimento regular mas curta
// no razão. Sem `activeIdx`, os meses anteriores ao nascimento entram como zero
// e a mediana vira zero — a conta pararia de derivar na projeção.
test('fetchOffBudgetProjectionInputs: conta recém-criada não tem a deriva afogada em zeros', () => {
  const db = makeOffBudgetDb();
  try {
    const tx = db.prepare(`INSERT INTO transactions
      (id,amount,date,acct,starting_balance_flag,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?)`);
    // Conta nasce em março e rende 500 no único mês em que existe.
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)')
      .run('off_novissimo', 'Corretora Nova', 1, 0);
    tx.run('sb_novissimo', 1000000, 20260301, 'off_novissimo', 1, 0, null);
    tx.run('rend_novissimo', 500, 20260315, 'off_novissimo', 0, 0, null);

    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    const nova = r.accounts.find(a => a.name === 'Corretora Nova');
    assert.equal(nova.drift, 500,
      'jan e fev não contam: a conta não existia, e ausência não é estabilidade');
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: acerto de saldo isolado fica na âncora e fora da deriva', () => {
  const db = makeOffBudgetDb();
  try {
    const tx = db.prepare(`INSERT INTO transactions
      (id,amount,date,acct,starting_balance_flag,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?)`);
    const ins = db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)');
    // Previdência: saldo inicial, duas contribuições pequenas e o saldo do plano
    // lançado como lançamento comum no único mês fechado.
    ins.run('off_prev', 'Previdência', 1, 0);
    tx.run('sb_prev', 38600000, 20260301, 'off_prev', 1, 0, null);
    tx.run('prev_a', 500000, 20260305, 'off_prev', 0, 0, null);
    tx.run('prev_b', 520000, 20260320, 'off_prev', 0, 0, null);
    tx.run('prev_acerto', 115800000, 20260331, 'off_prev', 0, 0, null);
    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    const prev = r.accounts.find(a => a.name === 'Previdência');
    assert.equal(prev.balance, 38600000 + 500000 + 520000 + 115800000, 'âncora mantém o acerto');
    assert.equal(prev.drift, 1020000, 'só as contribuições derivam');
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: primeiro depósito de conta sem saldo anterior deriva', () => {
  const db = makeOffBudgetDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)')
      .run('off_fgts', 'FGTS', 1, 0);
    const tx = db.prepare(`INSERT INTO transactions
      (id,amount,date,acct,starting_balance_flag,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?)`);
    tx.run('sb_fgts', 0, 20260301, 'off_fgts', 1, 0, null);
    tx.run('fgts_dep', 323478, 20260310, 'off_fgts', 0, 0, null);

    const fgts = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db)
      .accounts.find(a => a.name === 'FGTS');
    assert.equal(fgts.balance, 323478);
    assert.equal(fgts.drift, 323478, 'o depósito vale 100% do saldo, mas não há saldo anterior');
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: depósito do holerite nunca é acerto de saldo', () => {
  const db = makeOffBudgetDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)')
      .run('off_prevh', 'Previdência Holerite', 1, 0);
    const tx = db.prepare(`INSERT INTO transactions
      (id,amount,date,acct,starting_balance_flag,isParent,transferred_id,financial_id)
      VALUES (?,?,?,?,?,?,?,?)`);
    tx.run('sb_prevh', 1000000, 20260301, 'off_prevh', 1, 0, null, null);
    // 50% do saldo anterior: sem a marca seria acerto de saldo.
    tx.run('prevh_dep', 500000, 20260315, 'off_prevh', 0, 0, null, 'holerite:2026-03:mensal:prev:1234');
    tx.run('prevh_acerto', 500000, 20260320, 'off_prevh', 0, 0, null, null);

    const conta = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db)
      .accounts.find(a => a.name === 'Previdência Holerite');
    assert.equal(conta.balance, 2000000);
    assert.equal(conta.drift, 500000, 'só o depósito marcado deriva; o acerto sem marca fica fora');
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: acerto na mesma data do saldo inicial fica fora da deriva', () => {
  const db = makeOffBudgetDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)')
      .run('off_mesmo', 'Mesmo Dia', 1, 0);
    const tx = db.prepare(`INSERT INTO transactions
      (id,amount,date,acct,starting_balance_flag,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?)`);
    tx.run('sb_mesmo', 1000000, 20260301, 'off_mesmo', 1, 0, null);
    tx.run('acerto_mesmo', 500000, 20260301, 'off_mesmo', 0, 0, null);

    const conta = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db)
      .accounts.find(a => a.name === 'Mesmo Dia');
    assert.equal(conta.balance, 1500000, 'âncora mantém o acerto');
    assert.equal(conta.drift, 0, 'o acerto de 50% do saldo inicial do mesmo dia não deriva');
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: lançamento logo abaixo de 20% do saldo ainda é deriva', () => {
  const db = makeOffBudgetDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)')
      .run('off_lim', 'Limiar', 1, 0);
    const tx = db.prepare(`INSERT INTO transactions
      (id,amount,date,acct,starting_balance_flag,isParent,transferred_id)
      VALUES (?,?,?,?,?,?,?)`);
    tx.run('sb_lim', 8100000, 20260301, 'off_lim', 1, 0, null);
    tx.run('mov_lim', 1500000, 20260315, 'off_lim', 0, 0, null); // 18,5% do saldo anterior de 8.100.000

    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    assert.equal(r.accounts.find(a => a.name === 'Limiar').drift, 1500000);
  } finally { db.close(); }
});

test('fetchOffBudgetProjectionInputs: sem conta off-budget devolve zeros, não null', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE accounts (
        id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
        tombstone INTEGER DEFAULT 0
      );
      CREATE TABLE transactions (
        id TEXT, amount INTEGER, date INTEGER, acct TEXT,
        starting_balance_flag INTEGER DEFAULT 0,
        tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT,
        financial_id TEXT
      );
    `);
    // Orçamento sem imóvel nem investimento: patrimônio É o caixa, e a projeção
    // continua válida. Devolver null aqui esconderia o card sem motivo.
    const r = fetchOffBudgetProjectionInputs(20260401, OFF_HIST, db);
    assert.deepEqual(r, { anchor: 0, drift: 0, accounts: [] });
  } finally { db.close(); }
});

test('_summarizeMonth: taxa com a folha só com holerite do mês; a taxa atual e a meta não mudam', () => {
  const report = {
    income: { effective: 1000000 }, investimento: { spent: 100000, budgeted: 100000 }, reserva: { spent: 50000, budgeted: 50000 },
  };
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: { '2026-01:mensal': { competencia: '2026-01', tipo: 'mensal', fgtsRecolher: 72000,
    rubricas: [{ natureza: 'previdencia', valor: 50000 }, { natureza: 'imposto', valor: 999 }] } } });
  const withPayslip = _summarizeMonth('2026-01', report, doc);
  assert.equal(withPayslip.savingsRate, 15);
  assert.equal(withPayslip.savingsRateTarget, 15);
  assert.deepEqual(withPayslip.savingsRateWithPayroll,
    { rate: 21, aportes: 150000, patrocinadora: 0, fgts: 72000, employer: 72000, extraordinaria: 0, base: 1000000 });
  assert.equal(_summarizeMonth('2026-02', report, doc).savingsRateWithPayroll, null);
  assert.equal(_summarizeMonth('2026-01', report).savingsRateWithPayroll, null);
});


test('Fluxo: devolução de empréstimo em Xfers reduz caixa futuro sem receita nem despesa', () => {
  const db = makeCashLineDb();
  try {
    insertScheduleRow(db, { id: 'capital', amount: -500000, nextDate: 20260920,
      category: 'c_xfers', payee: 'p_regular' });
    const day = timelineOf(db, '2026-09', new Date(2026, 8, 15)).days[19];
    assert.equal(day.forecast.technical, -500000);
    assert.equal(day.forecast.income, 0);
    assert.equal(day.forecast.expense, 0);
    assert.equal(day.cash, -500000);
  } finally { db.close(); }
});


test('caixa previsto: transferência interna em datas distintas preserva as duas pontas até a realização', () => {
  const db = makeCleanCashDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('acc_brl_2', 'Conta própria', 0);
    const insert = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,schedule,tombstone,isParent,transferred_id,description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insert.run('sai', -10000, 20260815, null, 'acc_brl', null, 0, 0, 'entra', null);
    insert.run('entra', 10000, 20260816, null, 'acc_brl_2', null, 0, 0, 'sai', null);
    const before = timelineOf(db, '2026-08', new Date(2026, 7, 10));
    assert.equal(before.days[14].cash, -10000, 'saída prevista tem data própria');
    assert.equal(before.days[15].cash, 10000, 'entrada prevista tem data própria');
    const during = timelineOf(db, '2026-08', new Date(2026, 7, 15));
    assert.equal(during.days[14].cash, -10000, 'realização mantém a saída');
    assert.equal(during.days[15].cash, 10000, 'a contraparte prevista não desaparece');
    const after = timelineOf(db, '2026-08', new Date(2026, 7, 16));
    assert.deepEqual(before.days.map(d => d.cash), after.days.map(d => d.cash));
    assert.equal(after.totals.net, 0, 'transferência nunca vira resultado');
  } finally { db.close(); }
});
