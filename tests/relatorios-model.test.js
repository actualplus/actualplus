'use strict';
// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildHistoryView, buildTransferView } = require('../web/relatorios-model.js');

test('Relatórios: payload novo usa windowMonths como fonte do rótulo', () => {
  const view = buildHistoryView({ windowMonths: 8, meses: [{ label: 'Ago/26' }] });
  assert.equal(view.windowMonths, 8);
  assert.equal(view.windowLabel, 'Histórico · 8 meses fechados');
});

test('Relatórios: cache SWR legado rotula a quantidade real recebida', () => {
  const meses = Array.from({ length: 6 }, (_, i) => ({ label: `M${i + 1}` }));
  const view = buildHistoryView({ meses });
  assert.equal(view.windowMonths, 6);
  assert.equal(view.windowLabel, 'Histórico · 6 meses fechados');
});

test('Relatórios: mês sem dado vira lacuna em todas as projeções de apresentação', () => {
  const [month] = buildHistoryView({ meses: [{
    label: 'Set/25', hasData: false, incomeEffective: 0, totalExpenses: 0,
    savingsRate: 0, savingsRateTarget: 20, incomeRecurring: 0, incomeVariable: 0,
    fixedBudgeted: 0, guiltFreeBudgeted: 0, fixedSpent: 0, guiltFreeSpent: 0,
    otherSpent: 0,
  }] }).months;

  assert.equal(month.hasReportData, false);
  assert.equal(month.incomeTotalReais, null);
  assert.equal(month.expenseReais, null);
  assert.equal(month.savingsRateValue, null);
  assert.equal(month.savingsRateTargetValue, null);
  assert.equal(month.incomeRecurringReais, null);
  assert.equal(month.incomeVariableReais, null);
  assert.equal(month.recurringAverageReais, null);
  assert.equal(month.budgetComparison, null);
});

test('Relatórios: média recorrente exclui lacuna e payload sem hasData continua válido', () => {
  const view = buildHistoryView({ meses: [
    { label: 'Set/25', hasData: false, incomeRecurring: 0 },
    { label: 'Out/25', incomeRecurring: 100000 },
    { label: 'Nov/25', hasData: true, incomeRecurring: 200000 },
  ] });

  assert.deepEqual(view.months.map(month => month.incomeRecurringReais), [null, 1000, 2000]);
  assert.deepEqual(view.months.map(month => month.recurringAverageReais), [null, 1500, 1500]);
});

test('Relatórios: despesa da barra é totalExpenses — aporte e resgate são transferência', () => {
  const [month] = buildHistoryView({ meses: [{
    totalExpenses: 4037990, investSpent: -966, reservaSpent: 500,
  }] }).months;
  assert.equal(month.expenseReais, 40379.90);
});

test('Relatórios: modelo deriva líquido e composição mensal das transferências', () => {
  const view = buildTransferView([
    { label: 'Jul/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 50000 },
      '🐷 Reserva': { credit: 20000, debit: 0 },
    } },
    { label: 'Ago/26', byCategory: { '📈 Investimentos': { credit: 0, debit: 0 } } },
  ]);
  assert.deepEqual(view.months, [
    { label: 'Jul/26', net: -30000, movements: [
      { name: '🐷 Reserva', value: 20000, credit: 20000, debit: 0, bothWays: false },
      { name: '📈 Investimentos', value: -50000, credit: 0, debit: 50000, bothWays: false },
    ] },
    { label: 'Ago/26', net: 0, movements: [] },
  ]);
  assert.deepEqual(view.categories.map(category => category.name),
    ['🐷 Reserva', '📈 Investimentos']);
  assert.deepEqual(view.emptyLabels, ['Ago/26']);
});

test('Relatórios: categoria com os dois sentidos mostra as partes, mesmo de líquido zero', () => {
  // Renovação que quita outro empréstimo no mesmo mês: o líquido esconde o crédito
  // recebido; e dois movimentos que se anulam sumiam do detalhe.
  const view = buildTransferView([
    { label: 'Jul/26', byCategory: {
      '🔁 Empréstimos': { credit: 5000000, debit: 3000000 },
      '⚠️ Transferência': { credit: 800000, debit: 800000 },
    } },
  ]);
  assert.equal(view.months[0].net, 2000000);
  assert.deepEqual(view.months[0].movements, [
    { name: '⚠️ Transferência', value: 0, credit: 800000, debit: 800000, bothWays: true },
    { name: '🔁 Empréstimos', value: 2000000, credit: 5000000, debit: 3000000, bothWays: true },
  ]);
  assert.deepEqual(view.emptyLabels, []);
});

test('Relatórios: categoria herdada só conta no mês em que é chave própria', () => {
  // O servidor preserva nomes como "__proto__" como chave própria. Ao unir os
  // nomes entre meses, o mês sem essa chave não pode devolver o protótipo e
  // criar um movimento fantasma (NaN) nem deixar de ser uma lacuna.
  const view = buildTransferView([
    { label: 'Jul/26', byCategory: Object.fromEntries([
      ['__proto__', { credit: 0, debit: 50000 }],
    ]) },
    { label: 'Ago/26', byCategory: {} },
  ]);
  assert.deepEqual(view.months, [
    { label: 'Jul/26', net: -50000, movements: [
      { name: '__proto__', value: -50000, credit: 0, debit: 50000, bothWays: false },
    ] },
    { label: 'Ago/26', net: 0, movements: [] },
  ]);
  assert.deepEqual(view.emptyLabels, ['Ago/26']);
});

test('Relatórios: orçamento indisponível preserva o realizado e não inventa orçado nem Δ', () => {
  const meses = [{ label: 'Set/25', fixedBudgeted: 0, guiltFreeBudgeted: 0,
    fixedSpent: 300000, guiltFreeSpent: 100000, otherSpent: 50000 }];
  const [unavailable] = buildHistoryView({
    meses, budgetSemantics: { mode: 'envelope', available: false, reason: 'snapshot' },
  }).months;
  assert.deepEqual(unavailable.budgetComparison, { budgeted: null, spent: 450000, delta: null });

  const [available] = buildHistoryView({
    meses, budgetSemantics: { mode: 'envelope', available: true },
  }).months;
  assert.deepEqual(available.budgetComparison, { budgeted: 0, spent: 450000, delta: 450000 });
});

test('Relatórios: disponibilidade do orçado é por mês; o agregado só vale sem o campo', () => {
  const base = { fixedBudgeted: 100000, guiltFreeBudgeted: 0,
    fixedSpent: 300000, guiltFreeSpent: 0, otherSpent: 0 };
  const view = buildHistoryView({
    budgetSemantics: { mode: 'envelope', available: false },
    meses: [
      { ...base, label: 'Jul/26', budgetSemantics: { mode: 'envelope', available: true } },
      { ...base, label: 'Ago/26', budgetSemantics: { mode: 'envelope', available: false } },
      { ...base, label: 'Set/26' },
    ],
  });
  assert.deepEqual(view.months[0].budgetComparison, { budgeted: 100000, spent: 300000, delta: 200000 });
  assert.deepEqual(view.months[1].budgetComparison, { budgeted: null, spent: 300000, delta: null });
  assert.deepEqual(view.months[2].budgetComparison, { budgeted: null, spent: 300000, delta: null });
});
