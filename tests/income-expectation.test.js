'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildIncomeExpectation } = require('../actual/budget-semantics.js');
const { resolveIncomeBasis } = require('../actual/plano.js');
const { fetchIncomeBreakdown, incomeExpectation } = require('../actual/budget.js');

test('Tracking corrente preserva o piso do orçamento e soma apenas schedules pendentes', () => {
  const result = buildIncomeExpectation({
    mode: 'tracking', budgeted: 1000000, received: 1200000, scheduled: 300000, partial: true,
  });
  assert.equal(result.expected, 1500000);
  assert.equal(result.remaining, 300000);
  assert.equal(result.source, 'received-plus-schedules');
  assert.equal(result.confidence, 'committed');
  assert.equal(resolveIncomeBasis({ incomeExpectation: result }).amount, 1500000);
});

test('Tracking corrente sem agenda não inventa fonte de agenda quando há bônus', () => {
  const result = buildIncomeExpectation({
    mode: 'tracking', budgeted: 1000000, received: 1200000, partial: true,
  });
  assert.deepEqual({ expected: result.expected, source: result.source, confidence: result.confidence }, {
    expected: 1200000, source: 'received-only', confidence: 'observed',
  });
});

test('Tracking corrente usa a meta quando ela é maior que recebido e agenda', () => {
  const result = buildIncomeExpectation({
    mode: 'tracking', budgeted: 1000000, received: 200000, scheduled: 300000, partial: true,
  });
  assert.deepEqual({ expected: result.expected, remaining: result.remaining, source: result.source, confidence: result.confidence }, {
    expected: 1000000, remaining: 800000, source: 'tracking-budget', confidence: 'planned',
  });
});

test('Tracking corrente com a meta ATINGIDA segue receita observada — o piso é do consumidor', () => {
  // `plan > actual` estrito, de propósito: recebido == orçado é observação, não
  // previsão. Relaxar isto mudaria `source`/`confidence` no Big4 e no forecast;
  // a base dos pilares reconhece o orçado atingido em `actual/insights.js`.
  const result = buildIncomeExpectation({
    mode: 'tracking', budgeted: 500000, received: 500000, scheduled: 0, partial: true,
  });
  assert.deepEqual({ expected: result.expected, remaining: result.remaining, source: result.source, confidence: result.confidence }, {
    expected: 500000, remaining: 0, source: 'received-only', confidence: 'observed',
  });
});

test('Tracking encerrado usa somente receita recebida', () => {
  const result = buildIncomeExpectation({
    mode: 'tracking', budgeted: 1000000, received: 800000, scheduled: 300000, partial: false,
  });
  assert.deepEqual({ expected: result.expected, remaining: result.remaining, source: result.source }, {
    expected: 800000, remaining: 0, source: 'received-only',
  });
});

test('Envelope corrente representa receita recebida mais agenda pendente', () => {
  const result = buildIncomeExpectation({
    mode: 'envelope', budgeted: 9000000, received: 1000000, scheduled: 200000, partial: true,
  });
  assert.deepEqual(result, {
    mode: 'envelope', received: 1000000, expected: 1200000, remaining: 200000,
    source: 'received-plus-schedules', confidence: 'committed', partial: true, categories: [],
  });
});

test('Envelope encerrado não inventa previsão retroativa', () => {
  const result = buildIncomeExpectation({
    mode: 'envelope', received: 1000000, scheduled: 200000, partial: false,
  });
  assert.equal(result.expected, 1000000);
  assert.equal(result.source, 'received-only');
  assert.equal(result.confidence, 'observed');
});

test('Envelope corrente sem agenda expõe receita observada, não uma meta', () => {
  const result = buildIncomeExpectation({
    mode: 'envelope', received: 1000000, partial: true,
  });
  assert.deepEqual({ expected: result.expected, remaining: result.remaining, source: result.source, confidence: result.confidence }, {
    expected: 1000000, remaining: 0, source: 'received-only', confidence: 'observed',
  });
});

test('incomeExpectation soma somente schedules pendentes de receita, inclusive ranges', () => {
  const result = incomeExpectation({
    mode: 'envelope', received: 1000000, partial: true,
    schedules: [
      { amount: { num1: 200000 }, isIncome: 1 },
      { amount: -50000 },
      { amount: 300000, completed: true, isIncome: 1 },
    ],
  });
  assert.deepEqual({ expected: result.expected, remaining: result.remaining, source: result.source }, {
    expected: 1200000, remaining: 200000, source: 'received-plus-schedules',
  });
});

test('incomeExpectation: transferência/empréstimo nunca é receita prevista, mesmo com isIncome 1', () => {
  // Empréstimo em grupo técnico (Xfers) movimenta caixa, não receita. O
  // contrato é o mesmo de `sumScheduledIncome`/`classifyEntry`: transferência
  // vence a flag; crédito em categoria de despesa ou sem categoria é
  // reembolso/abatimento, não receita prevista.
  const result = incomeExpectation({
    mode: 'envelope', received: 500000, partial: true,
    schedules: [
      { amount: 500000, isIncome: 1 },
      { amount: 1500000, isIncome: null, transfer: true },
      { amount: 1500000, isIncome: 1, transfer: true },
      { amount: 1500000, isIncome: 0, transfer: true },
      { amount: 60000, isIncome: 0 },
      { amount: 70000, isIncome: null },
    ],
  });
  assert.equal(result.expected, 1000000);
  assert.equal(result.source, 'received-plus-schedules');
});

test('fetchIncomeBreakdown usa categorias do snapshot recebido e mantém o wrapper compatível', () => {
  const rows = fetchIncomeBreakdown('2026-08', {
    snapshot: {
      mode: 'tracking',
      available: true,
      groups: [{
        isIncome: true,
        categories: [{ name: 'Salário', allocated: 1000000, received: 800000 }],
      }],
    },
    schedules: [{ amount: 200000 }],
  });
  assert.deepEqual(rows, [{
    name: 'Salário', budgeted: 1000000, received: 800000, remaining: 200000,
  }]);
});
