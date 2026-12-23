'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildAllocationSummary } = require('../actual');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');
const { compositionView } = require('../web/plano-model.js');

/** Crédito sem categoria de 50.000 como único movimento de Outros. */
function report({ envelope = false, savings = 0, other = 0, fixed = 100000, guiltFree = 0,
  extraordinary = 0 } = {}) {
  return {
    ...(envelope ? { budgetSemantics: { mode: 'envelope', available: true, toBudget: 30000 } } : {}),
    income: { budgeted: 600000, received: 600000, effective: 600000,
      ...(extraordinary ? { payroll: { extraordinaryCreditedNet: extraordinary } } : {}) },
    fixos: { budgeted: 0, spent: fixed, groups: [{ group: 'Moradia',
      categories: [{ name: 'Aluguel', spent: fixed }] }] },
    guiltFree: { budgeted: 0, spent: guiltFree, groups: [] },
    other: { budgeted: 0, spent: other, groups: [] },
    hiddenExpenses: 0,
    // O piso zero do envelope vale só para o gasto não planejado.
    unplanned: { uncategorized: { total: envelope ? 0 : -50000 } },
    expenses: { uncategorized: -50000, total: 100000 + other - 50000 },
    investimento: { netFlow: 0, spent: 0 },
    reserva: { netFlow: savings, spent: savings },
  };
}

function composition(options) {
  const summary = buildAllocationSummary(report(options), { isCurrentMonth: false });
  return { summary, view: compositionView({ allocation: summary }) };
}

for (const envelope of [false, true]) {
  const mode = envelope ? 'Envelope' : 'Tracking';

  test(`${mode}: Outros negativo não é resgate e segue à esquerda do zero`, () => {
    const { summary, view } = composition({ envelope });
    const other = view.segments.find(segment => segment.key === 'other');

    assert.equal(summary.withdrawals.total, 0);
    assert.equal(view.withdrawn, 0);
    assert.equal(view.hasWithdrawal, false);
    assert.equal(other.amount, -50000);
    assert.ok(other.startPct < view.zeroPct);
    assert.equal(view.showZeroMarker, true);
  });

  test(`${mode}: resgate da Reserva junto de Outros negativo conta só o resgate`, () => {
    const { summary, view } = composition({ envelope, savings: -70000 });

    assert.equal(view.withdrawn, summary.withdrawals.total);
    assert.equal(view.withdrawn, 70000);
    assert.equal(view.leftoverFromIncome, null, 'não há frase de sobra da receita');
  });
}

/** @type {[string, Parameters<typeof report>[0]][]} */
const REFUNDS = [
  ['Custos Fixos negativo', { fixed: -20000 }],
  ['Gasto livre negativo', { guiltFree: -20000 }],
  ['Gasto livre negativo com receita extraordinária', { guiltFree: -20000, extraordinary: 300000 }],
];

for (const [name, parcels] of REFUNDS) {
  test(`Tracking: ${name} e resgate não afirmam sobra da receita`, () => {
    // Outros positivo: isola o reembolso do crédito sem categoria.
    const { view } = composition({ other: 90000, savings: -70000, ...parcels });

    assert.equal(view.leftoverFromIncome, null);
    assert.equal(view.leftoverFromExtraordinary, null);
    assert.equal(view.withdrawn, 70000);
  });
}

test('Envelope não afirma sobra da receita nem com Outros positivo', () => {
  const { view } = composition({ envelope: true, other: 90000, savings: -70000 });

  assert.equal(view.leftoverFromIncome, null);
  assert.equal(view.leftoverFromExtraordinary, null);
});

test('Tracking sem Outros negativo mantém a sobra da receita', () => {
  const { summary, view } = composition({ other: 90000, savings: -70000 });

  assert.equal(view.leftoverFromIncome, summary.unallocatedFromIncome);
});

test('GRADE HIST: em Envelope com crédito sem categoria as linhas somam o total', () => {
  for (const envelope of [false, true]) {
    const grade = buildHistoricalGrade([
      { month: '2026-07', label: 'jul/26', report: report({ envelope }) },
    ]);
    const outros = grade.buckets.find(bucket => bucket.key === 'outros');
    const linha = outros.groups.flatMap(group => group.cats)
      .find(cat => cat.cat === 'Sem categoria');
    const soma = grade.buckets.filter(bucket => ['fixos', 'guilt', 'outros'].includes(bucket.key))
      .reduce((total, bucket) => total + bucket.values[0], 0);

    assert.equal(linha.values[0], -50000);
    assert.equal(soma, 50000);
  }
});
