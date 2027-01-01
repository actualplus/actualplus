'use strict';

const { annualExpenses, annualBudget } = require('../actual/resumo-anual-categorias.js');
const { daysBetween } = require('../lib/dates.js');
const { annualHealth } = require('../actual/resumo-anual-saude.js');

const NOT_AVAILABLE = { value: null, ipcaRate: null, ipcaMonth: null, from: null, to: null, reason: 'no_payslip' };
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

/** @returns {ReturnType<typeof import('../actual/resumo-anual.js').readAnnualSummary>} */
function annualReviewFixture({ empty = false, noPayroll = false, noDebt = false, workTrips = false, late = false, unquoted = false, evolution = false, year = 2024 } = {}) {
  const keys = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const monthsCovered = empty ? [] : late ? keys.slice(6, 10) : keys;
  const payrollAvailable = !empty && !noPayroll;
  const debitAvailable = !empty && !noDebt;
  const activeMonths = monthsCovered.map((month, i) => {
    const rows = Array.from({ length: 60 }, (_, j) => {
      const actual = 885_953 + j * 57 + i * 33;
      const budgeted = actual - (j % 9 === 0 ? j * 419 : -j * 27);
      return { id: 'c' + j, name: 'Despesa de demonstração ' + (j + 1),
        groupId: 'g' + Math.floor(j / 6), group: 'Grupo de demonstração ' + (Math.floor(j / 6) + 1),
        kind: 'expense', month, actual, budgeted, comparisonLimit: budgeted + (j % 9 === 0 ? 17 : 0) };
    });
    rows.push({ id: 'c-uncategorized', name: 'Reembolso eventual', groupId: 'misc', group: 'Ajustes',
      kind: 'expense', month, actual: -1_507, budgeted: 0, comparisonLimit: 0 });
    const expense = sum(rows, 'actual');
    const differences = [8_000_011, 8_200_022, 8_400_033, 6_600_044, 5_800_055, 2_000_066,
      -4_200_077, -5_400_088, -6_600_099, 2_800_101, 5_000_111, 6_200_121];
    const regular = evolution ? expense + differences[Number(month.slice(5)) - 1] : 47_199_911 + i * 213_928;
    const extraordinary = !evolution && payrollAvailable && i % 3 === 0 ? 22_500_020 : 0;
    const income = regular + extraordinary;
    const aportes = 3_012_357;
    const consignadoPrincipal = payrollAvailable && debitAvailable ? 801_937 : 0;
    return { rows, result: { month, income, expense, result: income - expense, aportes, consignadoPrincipal,
      consignadoSemComposicao: 0, cash: income - expense - aportes - consignadoPrincipal,
      regularIncome: payrollAvailable ? regular : null, extraordinaryIncome: payrollAvailable ? extraordinary : null,
      unclassifiedIncome: payrollAvailable ? 0 : income, reason: null } };
  });
  const results = activeMonths.map(row => row.result);
  if (!evolution && payrollAvailable && monthsCovered.length === 12) {
    const extra = 999_999_999 - sum(results, 'income');
    const first = results[0];
    first.extraordinaryIncome += extra;
    first.income += extra;
    first.result += extra;
    first.cash += extra;
  }
  const result = Object.fromEntries(['income', 'expense', 'result', 'aportes', 'consignadoPrincipal', 'cash',
    'consignadoSemComposicao', 'regularIncome', 'extraordinaryIncome', 'unclassifiedIncome'].map(key => [
    key, results.some(row => row[key] != null) ? sum(results, key) : null,
  ]));
  result.reason = empty ? 'no_history' : null;
  // As quantias maiores também aparecem em uma mesma linha de orçamento.
  const expenses = annualExpenses(activeMonths.flatMap(row => row.rows), monthsCovered);
  const budget = annualBudget((late ? [] : activeMonths).map(({ result: row, rows }, i) => ({
    month: row.month, expenses: { uncategorized: 0 }, budgetSemantics: { available: true, mode: 'tracking' },
    categoryFacts: evolution ? [...rows, { id: 'inc', name: 'Receita de demonstração', groupId: 'income', group: 'Receitas',
      kind: 'income', actual: row.income - 101, budgeted: row.income - 101 + (i < 3 ? 1 : 0),
      comparisonLimit: row.income - 101 + (i < 3 ? 1 : 0) }] : rows,
  })));
  /** @type {ReturnType<typeof annualReviewFixture>['debt']} */
  const debt = {
    service: debitAvailable ? 95_689_442 : null, income: debitAvailable ? result.regularIncome ?? result.income : null,
    byMonth: [], months: debitAvailable ? monthsCovered : [], reason: debitAvailable ? null : 'no_debt_configuration',
    overdraftDays: debitAvailable ? 107 : null, overdraftReason: debitAvailable ? null : 'no_credit_limit',
    cost: debitAvailable ? { total: 1_423_991, days: 366, dailyAverage: 3891, byDay: [], loansWithoutSplit: ['Empréstimo exemplo'],
      installmentsWithoutCost: [], byNature: [{ id: 'jurosEmprestimo', total: 505_007 }, { id: 'jurosConta', total: 901_973 },
        { id: 'iof', total: 17_011 }] } : null,
  };
  const assets = empty ? null : 999_999_999;
  const debts = empty ? null : noDebt ? 0 : 203_751_292;
  const change = empty ? null : 19_298_001;
  const wealth = { closing: empty ? null : assets - debts, debt: debts, assets, change, transfersToExcluded: unquoted ? 20_125 : 0,
    openingMonth: empty ? null : late ? `${year}-07` : `${year - 1}-12`, closingMonth: monthsCovered.at(-1), reason: empty ? 'no_history' : null,
    closingReason: empty ? 'no_closing_history' : null, entrants: [],
    classes: empty ? [] : [{ classification: 'asset', change: change - (unquoted ? 20_125 : 0),
      closing: assets, comparableAccounts: 1, comparableOpening: assets - change, comparableClosing: assets }],
    excludedAccounts: unquoted ? ['Conta de teste USD'] : [], unquotedAccounts: unquoted ? ['Conta de teste USD'] : [] };
  const credit = { used: debitAvailable ? 301_011 : null, limit: debitAvailable ? 910_000 : null,
    reserveBalance: empty ? null : 50_111, reason: debitAvailable ? null : 'no_credit_limit' };
  const health = annualHealth(result, monthsCovered.length, empty ? null : 400_000_000, debt, credit, wealth);
  const point = { components: [], deductions: {} };
  const payroll = payrollAvailable ? {
    reason: null, receivedReason: null, salaryMonths: [],
    start: { ...point, month: monthsCovered[0], gross: 2_304_611, base: 1_901_483 },
    finish: { ...point, month: monthsCovered.at(-1), gross: 2_533_524, base: 2_010_000 },
    raises: [
      { month: `${year}-08`, component: 'Salário base', from: 1_901_483, to: 2_010_000 },
      { month: `${year}-08`, component: 'Adicional', from: 403_128, to: 523_524 },
    ],
    realGain: { reason: late ? 'ipca_window_mismatch' : null, value: late ? null : 2_533_524 / 2_304_611 / 1.045 - 1, ipcaRate: 0.045, ipcaMonth: monthsCovered.at(-1),
      from: `${year - 1}-12`, to: monthsCovered.at(-1) },
    bridge: { reason: null, from: monthsCovered[0], to: monthsCovered.at(-1), gross: 228_913, cash: 82_417,
      destinations: { imposto: 70_121, previdencia: 51_573, consignado: 23_000, outro: 1802 }, creditAdjustment: 0 },
    receivedByType: [{ type: 'mensal', amount: result.regularIncome }, { type: 'plr', amount: result.extraordinaryIncome }],
  } : { start: null, finish: null, raises: null, reason: 'no_payslip', receivedReason: 'no_payslip', salaryMonths: [],
    bridge: { from: null, to: null, gross: null, destinations: null, creditAdjustment: null, cash: null, reason: 'no_salary_comparison' },
    realGain: NOT_AVAILABLE, receivedByType: null };
  const transfers = empty ? { loans: null, contributions: null, other: null, reason: 'no_history' } : {
    reason: null,
    loans: { in: debitAvailable ? 80_078_191 : 0, out: debitAvailable ? 7_119_932 : 0, payrollPrincipal: result.consignadoPrincipal, payrollUnclassified: 0 },
    contributions: { in: 1_321_957, out: result.aportes, payroll: payrollAvailable ? 477_303 : 0, payrollExtraordinary: 0 },
    other: { in: 0, out: 201_771, byCategory: [{ id: 'transfer', name: 'Transferência de exemplo', in: 0, out: 201_771 }] },
  };
  const through = late ? `${year}-10-30` : `${year}-12-31`;
  const from = monthsCovered.length ? monthsCovered[0] + '-01' : null;
  return {
    year, asOf: `${year + 1}-01-02`, through,
    coverage: { from, days: from ? daysBetween(from, through) + 1 : null,
      startReason: empty ? 'no_history' : late ? 'year_started_late' : null, endReason: late ? 'year_in_progress' : null },
    months: keys.map(month => results.find(row => row.month === month) ?? { month, result: null }),
    result, expenses, budget, payroll, debt, wealth, transfers, health,
    workTrips: workTrips && !empty
      ? { allowance: 300_013, reimbursement: 40_011, grossExpense: 120_007, balance: 220_017, hasActivity: true }
      : null,
  };
}

module.exports = { annualReviewFixture };
