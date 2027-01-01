'use strict';
// @ts-check

const { naturezaDe } = require('./classificacao.js');
const { recordedCategories } = require('./orcamento-explicito.js');

/** Detalhe opcional do leitor mensal, depois de resolver fusões e apurar a atividade. @param {any} input */
function monthlyFacts({ db, budgetedRows, spentMap, aporteCatIds, budgetSemantics, rbMonth, payroll }) {
  const { available, mode, beforeEnvelopeStart } = budgetSemantics;
  const recorded = available ? recordedCategories(db, mode, rbMonth) : new Set();
  return {
    categoryFacts: budgetedRows.flatMap(row => {
      const { natureza } = naturezaDe({ categoryId: row.id, group: row.grp, isIncome: row.is_income, aporteCatIds });
      if (natureza === 'transferencia') return [];
      const income = natureza === 'receita';
      const amount = spentMap.get(row.id) ?? 0;
      const planned = available && !beforeEnvelopeStart && !(income && mode === 'envelope')
        && row.allocated != null && (row.allocated !== 0 || recorded.has(row.id));
      return [{ id: row.id, name: row.cat, groupId: row.grpId, group: row.grp,
        kind: income ? 'income' : 'expense', actual: income ? amount : -amount,
        budgeted: planned ? row.allocated : null,
        comparisonLimit: planned ? (mode === 'envelope' ? (row.capacity ?? row.allocated) : row.allocated) : null }];
    }),
    paidPayslips: [...payroll.matchedRegularPayslips, ...payroll.extraordinaryCreditedPayslips],
    hasPayslip: payroll.regularPayslips.length > 0 || payroll.extraordinaryPayslips.length > 0,
  };
}

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

/** O mês parcial conta na média como um mês observado. Semestre sem cobertura fica nulo. */
function expenseTotals(rows, months) {
  const total = sum(rows, 'actual');
  const first = rows.filter(row => row.month.slice(5) <= '06');
  const firstHalf = months.some(month => month.slice(5) <= '06') ? sum(first, 'actual') : null;
  const secondHalf = months.some(month => month.slice(5) > '06') ? total - sum(first, 'actual') : null;
  return { total, monthlyAverage: Math.round(total / months.length), firstHalf, secondHalf,
    difference: firstHalf == null || secondHalf == null ? null : secondHalf - firstHalf,
    reason: firstHalf == null || secondHalf == null ? 'semester_unavailable' : null };
}

function grouped(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return [...groups.values()];
}

function annualExpenses(rows, months) {
  if (!months.length) return { groups: [], total: null, reason: 'no_history' };
  return { total: sum(rows, 'actual'), reason: null, groups: grouped(rows, 'groupId').map(group => ({
    id: group[0].groupId, name: group[0].group, ...expenseTotals(group, months),
    categories: grouped(group, 'id').map(category => ({
      id: category[0].id, name: category[0].name, ...expenseTotals(category, months),
    })),
  })) };
}

function budgetTotals(rows, kind) {
  const months = grouped(rows, 'month');
  const within = months.filter(month => kind === 'income'
    ? sum(month, 'actual') >= sum(month, 'comparisonLimit')
    : sum(month, 'actual') <= sum(month, 'comparisonLimit'));
  return { budgeted: rows.length ? sum(rows, 'budgeted') : null, actual: rows.length ? sum(rows, 'actual') : null,
    comparisonLimit: rows.length ? sum(rows, 'comparisonLimit') : null,
    monthsCompared: months.length, monthsWithin: rows.length ? within.length : null,
    reason: rows.length ? null : 'no_budget' };
}

function budgetExclusions(reports, months, monthly, kind) {
  if (!monthly) return null;
  // Os descontos dos meses sem comparação já integram o total desses meses.
  return months.reduce((totals, { reason }, index) => {
    const report = reports[index];
    if (reason) totals.uncompared += monthly[index][kind];
    else if (kind === 'expense') totals.payrollDeductions += report.fixos.payroll.total;
    else if (report.income.resultReceived != null && report.income.receivedRaw != null) {
      totals.payrollIncomeAdjustment += report.income.resultReceived - report.income.receivedRaw;
    }
    return totals;
  }, { uncompared: 0, payrollDeductions: 0, payrollIncomeAdjustment: 0 });
}

/** @param {any[]} reports @param {{income:number, expense:number}[]|null} [monthly] */
function annualBudget(reports, monthly = null) {
  const covered = reports.filter(report => report.categoryFacts.some(row => row.budgeted != null));
  const byKind = kind => {
    const selected = covered.flatMap(report => {
      const rows = report.categoryFacts.filter(row => row.kind === kind);
      if (!rows.some(row => row.budgeted != null)) return [];
      const active = rows.filter(row => row.budgeted != null || row.actual !== 0);
      if (kind === 'expense') {
        active.push({ id: null, name: 'uncategorized', groupId: null, group: 'uncategorized', kind,
          actual: report.expenses.uncategorized, budgeted: null, comparisonLimit: null });
      }
      return active.map(row => ({ ...row, month: report.month,
        budgeted: row.budgeted ?? 0, comparisonLimit: row.comparisonLimit ?? 0 }));
    });
    const totals = budgetTotals(selected, kind);
    const unavailable = reports.some(report => !report.budgetSemantics.available);
    const envelope = reports.length && reports.every(report => report.budgetSemantics.mode === 'envelope');
    const months = reports.map(report => ({ month: report.month,
      reason: !report.budgetSemantics.available ? 'budget_unavailable'
        : kind === 'income' && report.budgetSemantics.mode === 'envelope' ? 'not_applicable'
          : report.categoryFacts.some(row => row.kind === kind && row.budgeted != null) ? null : 'no_budget' }));
    return { ...totals, months, exclusions: budgetExclusions(reports, months, monthly, kind),
      reason: totals.reason == null ? null : !reports.length ? 'no_history'
      : unavailable ? 'budget_unavailable' : envelope && kind === 'income' ? 'not_applicable' : totals.reason,
    groups: grouped(selected, 'groupId').map(group => ({
      id: group[0].groupId, name: group[0].group, ...budgetTotals(group, kind),
      categories: grouped(group, 'id').map(category => ({
        id: category[0].id, name: category[0].name, ...budgetTotals(category, kind),
      })),
    })) };
  };
  return { income: byKind('income'), expense: byKind('expense'), excluded: ['payroll_deductions'],
    months: reports.map(report => ({ month: report.month,
      reason: !report.budgetSemantics.available ? 'budget_unavailable'
        : covered.includes(report) ? null : 'no_budget' })) };
}

module.exports = { monthlyFacts, annualExpenses, annualBudget };
