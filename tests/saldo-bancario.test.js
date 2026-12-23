'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const POSITION = { contas: [
  { id: 'banco', name: 'Conta', balance: 100000, tipo: 'caixa', limite: null },
] };

test('saldo bancário: a busca é uma só e o dia útil não muda o crédito', () => {
  const facade = require.resolve('../actual/index.js');
  const previous = require.cache[facade];
  /** @type {Array<number>} */
  const calls = [];
  const sal = { id: 'sal', kind: 'schedule', name: 'Salário', date: '2026-12-30',
    amount: 300000, account: 'banco', categoryId: 'c-sal', overdue: false };
  require.cache[facade] = /** @type {any} */ ({
    id: facade, filename: facade, loaded: true, exports: {
      fetchAccountCashEvents: /** @param {number} days */ days => { calls.push(days); return [sal]; },
      nextSalarySchedule: () => ({ id: 'sal', name: 'Salário', date: '2026-12-30', overdue: false }),
      fetchSalaryCategoryIds: () => new Set(['c-sal']),
    },
  });
  try {
    const { fetchAccountCash } = require('../actual/saldo-bancario.js');
    fetchAccountCash(POSITION, new Date(2026, 10, 2, 12));
    assert.deepEqual(calls, [60]);
  } finally {
    if (previous) require.cache[facade] = previous;
    else delete require.cache[facade];
  }
});

test('saldo bancário: salário já lançado como lançamento futuro vinculado é o próximo salário', () => {
  const facade = require.resolve('../actual/index.js');
  const previous = require.cache[facade];
  const { nextSalarySchedule } = require('../actual/budget.js');
  const lancado = { id: 'tx-sal', kind: 'future-transaction', scheduleId: 'sal', name: 'Salário',
    date: '2026-12-05', amount: 300000, account: 'banco', categoryId: 'c-sal', overdue: false };
  const proximo = { id: 'sal', kind: 'schedule', name: 'Salário', date: '2027-01-05',
    amount: 300000, account: 'banco', categoryId: 'c-sal', overdue: false };
  require.cache[facade] = /** @type {any} */ ({
    id: facade, filename: facade, loaded: true, exports: {
      fetchAccountCashEvents: () => [lancado, proximo],
      nextSalarySchedule,
      fetchSalaryCategoryIds: () => new Set(['c-sal']),
    },
  });
  try {
    const { fetchAccountCash } = require('../actual/saldo-bancario.js');
    const cash = fetchAccountCash(POSITION, new Date(2026, 10, 20, 12));
    assert.equal(cash.salary.date, '2026-12-05', 'não pula para o salário seguinte');
    assert.equal(cash.salary.payday, '2026-12-04', 'sábado: o crédito vem na sexta anterior');
  } finally {
    if (previous) require.cache[facade] = previous;
    else delete require.cache[facade];
  }
});

test('saldo bancário: salário em feriado antecipa; antecipado já passado vira hoje', () => {
  const facade = require.resolve('../actual/index.js');
  const previous = require.cache[facade];
  let salaryDate = '2026-12-25';
  const exportsOf = () => ({
    fetchAccountCashEvents: () => [{ id: 'sal', kind: 'schedule', name: 'Salário', date: salaryDate,
      amount: 300000, account: 'banco', categoryId: 'c-sal', overdue: false }],
    nextSalarySchedule: () => ({ id: 'sal', name: 'Salário', date: salaryDate, overdue: false }),
    fetchSalaryCategoryIds: () => new Set(['c-sal']),
  });
  require.cache[facade] = /** @type {any} */ ({
    id: facade, filename: facade, loaded: true, exports: exportsOf() });
  try {
    const { fetchAccountCash } = require('../actual/saldo-bancario.js');
    const feriado = fetchAccountCash(POSITION, new Date(2026, 11, 1, 12));
    assert.deepEqual([feriado.salary.date, feriado.salary.payday], ['2026-12-25', '2026-12-24']);
    salaryDate = '2026-12-27';
    const passado = fetchAccountCash(POSITION, new Date(2026, 11, 26, 12));
    assert.equal(passado.salary.payday, '2026-12-26', 'nunca antes de hoje');
  } finally {
    if (previous) require.cache[facade] = previous;
    else delete require.cache[facade];
  }
});
