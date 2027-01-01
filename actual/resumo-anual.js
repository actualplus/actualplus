'use strict';
// @ts-check
// Contrato de leitura para um relatório anual. Valores monetários em centavos,
// razões como frações, datas civis ISO. O cálculo do razão roda fora da thread principal.

const { Worker } = require('node:worker_threads');
const dates = require('../lib/dates.js');
const config = require('../config/config.js');
const { warn, errMsg } = require('../lib/utils.js');
const { findBudgetDbPath, fetchEarliestTxnMonth } = require('./db.js');
const { loadBudgetContext } = require('./budget-semantics.js');
const { fetchMonthlySpendingReport, buildAllocationSummary } = require('./insights.js');
const { fetchTransferItems } = require('./fluxo.js');
const { readDebtServiceForMonth } = require('./comprometimento.js');
const { readMoneyCost } = require('./custo-dinheiro.js');
const { annualExpenses, annualBudget } = require('./resumo-anual-categorias.js');
const { annualPayroll } = require('./resumo-anual-holerite.js');
const { annualWealth, annualCredit, readWealthAccounts } = require('./resumo-anual-patrimonio.js');
const { annualHealth } = require('./resumo-anual-saude.js');

const RESULT_KEYS = ['income', 'expense', 'result', 'aportes', 'consignadoPrincipal', 'consignadoSemComposicao', 'cash',
  'regularIncome', 'extraordinaryIncome', 'unclassifiedIncome'];
const EMPTY_CONTRACTS = { contas: {}, schemaVersion: /** @type {const} */ (1) };
const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0);
const intDate = iso => Number(iso.replaceAll('-', ''));

function yearWindow(year, asOf) {
  if (!Number.isInteger(year) || year < 1001 || year > 9998) throw new RangeError('invalid_year');
  const from = `${year}-01-01`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || dates.isoDate(dates.parseIso(asOf)) !== asOf || asOf < from
    || asOf > dates.isoDateBRT()) throw new RangeError('invalid_cutoff');
  const last = `${year}-12-31`;
  const end = asOf < last ? asOf : last;
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  return { from, end, months, inProgress: end < last };
}

function monthlyResult(report) {
  const { monthResult } = buildAllocationSummary(report, { isCurrentMonth: report.regime === 'current' });
  const extra = report.hasPayslip ? report.income.payroll?.extraordinaryCreditedNet ?? 0 : null;
  return { month: report.month, ...monthResult, extraordinaryIncome: extra,
    regularIncome: extra == null ? null : monthResult.income - extra,
    unclassifiedIncome: extra == null ? monthResult.income : 0,
    incomeSplitReason: extra == null ? 'no_payslip' : null, reason: null };
}

function annualResult(rows) {
  const totals = RESULT_KEYS.map(key => [key, rows.some(row => row[key] != null) ? sum(rows, key) : null]);
  return { ...Object.fromEntries(totals), reason: rows.length ? null : 'no_history',
    incomeSplitReason: rows.some(row => row.incomeSplitReason) ? 'no_payslip' : null };
}

function expenseRows(reports, monthly) {
  return reports.flatMap((report, index) => [
    ...report.categoryFacts.filter(row => row.kind === 'expense'),
    { id: null, groupId: null, name: 'uncategorized', group: 'uncategorized',
      actual: report.expenses.uncategorized },
    { id: 'payroll_deductions', groupId: 'payroll_deductions', name: 'payroll_deductions',
      group: 'payroll_deductions', actual: report.fixos.payroll.total },
  ].map(row => ({ ...row, month: monthly[index].month })));
}

function annualTransfers(db, from, end, reports, result) {
  if (!from) return { loans: null, contributions: null, other: null, reason: 'no_history' };
  const aporteAccountIds = new Set();
  for (const report of reports) for (const zone of [report.investimento, report.reserva]) {
    if (zone.available && zone.accountId) aporteAccountIds.add(zone.accountId);
  }
  const rows = fetchTransferItems(db, { from: intDate(from), to: intDate(end), aporteAccountIds,
    includeClassification: true, includeClosedAccounts: true });
  const transfers = {
    loans: { in: 0, out: 0, payrollPrincipal: result.consignadoPrincipal,
      payrollUnclassified: result.consignadoSemComposicao },
    contributions: { in: 0, out: 0, payroll: 0, payrollExtraordinary: 0 },
    other: { in: 0, out: 0 }, reason: null,
  };
  // Retira a parcela reconhecida e os estornos alocados, pelo valor de cada lançamento.
  const loanOffsets = new Map();
  for (const report of reports) for (const { id, amount } of report.payroll.loanTransferOffsets ?? []) {
    if (id) loanOffsets.set(id, (loanOffsets.get(id) ?? 0) + amount);
  }
  const byCategory = new Map();
  for (const row of rows) {
    const offset = loanOffsets.get(row.id);
    if (offset === row.amount || row.classification?.natureza !== 'transferencia') continue;
    const amount = row.amount - (offset ?? 0);
    const subtype = row.classification.subtipo;
    const target = subtype === 'emprestimo' ? transfers.loans
      : subtype === 'aporte' || subtype === 'resgate' ? transfers.contributions : transfers.other;
    const direction = amount > 0 ? 'in' : 'out';
    target[direction] += Math.abs(amount);
    if (target === transfers.other) {
      const { categoryId: id, category: name } = row;
      if (!byCategory.has(id)) byCategory.set(id, { id, name, in: 0, out: 0 });
      byCategory.get(id)[direction] += Math.abs(amount);
    }
  }
  for (const report of reports) {
    transfers.contributions.out += report.investimento.contributed + report.reserva.contributed;
    transfers.contributions.in += report.investimento.withdrawn + report.reserva.withdrawn;
    transfers.contributions.payroll += report.payroll.pensionOutsidePillar?.regular ?? report.investimento.payroll;
    transfers.contributions.payrollExtraordinary += report.payroll.pensionOutsidePillar?.extraordinary
      ?? report.investimento.payrollExtraordinary;
  }
  return { ...transfers, other: { ...transfers.other, byCategory: [...byCategory.values()] } };
}

function annualDebtCost(db, from, end, planConfig, contractsDoc) {
  if (!from) return null;
  const days = dates.daysBetween(from, end) + 1;
  const cost = readMoneyCost(db, dates.parseIso(end), planConfig, contractsDoc ?? EMPTY_CONTRACTS, days);
  const byDay = new Map();
  for (const item of cost.transactions) byDay.set(item.date, (byDay.get(item.date) ?? 0) + item.amount);
  return { total: cost.total, days, dailyAverage: Math.round(cost.total / days),
    byNature: cost.components.map(({ id, total }) => ({ id, total })),
    byDay: [...byDay].reverse().map(([date, total]) => ({ date, total })),
    installmentsWithoutCost: cost.installmentsWithoutCostDetails, loansWithoutSplit: cost.loansWithoutSplit };
}

function annualDebtService(db, months, options) {
  const byMonth = months.map(month => {
    const measure = readDebtServiceForMonth(db, month, options);
    return { month, service: measure?.debtMonthly ?? null, income: measure?.incomeMonthly ?? null,
      incomeMonths: measure?.incomeMonths.map(({ month }) => ({ month, observed: month >= options.earliest })) ?? [],
      ratio: measure?.ratio ?? null, reason: !measure ? 'no_debt_configuration'
        : measure.ratio == null ? 'no_positive_denominator' : null };
  });
  const used = byMonth.filter(row => row.ratio != null);
  return { service: used.length ? sum(used, 'service') : null, income: used.length ? sum(used, 'income') : null,
    months: used.map(row => row.month), byMonth,
    reason: used.length ? null : byMonth[0]?.reason ?? 'no_history' };
}

/** @param {any} db @param {number} year @param {any} options */
function readAnnualSummary(db, year, options = {}) {
  const { asOf = dates.isoDateBRT(), snapshots = null, planConfig = config.actualBudget,
    payslipDoc = require('./holerite.js').payslipStore.read(),
    contractsDoc = require('./contratos-divida.js').debtContractsStore.read(),
    conditionsDoc = require('./condicoes-divida.js').conditionsStore.read(),
    history = require('../lib/state.js').loadState().netWorthHistory,
    profiles = require('./financial-profile-store.js').financialProfileStore.read(),
    indicators = require('./indicadores-store.js').indicadoresStore.read() } = options;
  const window = yearWindow(year, asOf);
  const { end } = window;
  const firstMonth = fetchEarliestTxnMonth(db);
  // Se o primeiro mês coincide com uma prévia, confira se o primeiro lançamento já ocorreu.
  const startsAfterCut = window.inProgress && firstMonth === end.slice(0, 7)
    && !db.prepare('SELECT 1 FROM transactions WHERE tombstone = 0 AND date <= ? LIMIT 1').get(intDate(end));
  const earliest = startsAfterCut ? null : firstMonth;
  const observed = window.months.filter(month => earliest != null && month >= earliest && month <= end.slice(0, 7));
  const from = observed.length ? `${observed[0]}-01` : null;
  const referenceDate = dates.parseIso(asOf);
  const cache = new Map();
  const reportOf = month => {
    if (!cache.has(month)) cache.set(month, fetchMonthlySpendingReport(month, db, 0, {
      includeAccounts: false, includeTransactions: false, annualFacts: true,
      referenceDate, planConfig, payslipDoc, contractsDoc, conditionsDoc,
      budgetSnapshot: snapshots?.get(month) ?? null, readClosedReport: reportOf,
    }));
    return cache.get(month);
  };
  const reports = observed.map(reportOf);
  const rows = reports.map(monthlyResult);
  const result = annualResult(rows);
  const expenses = expenseRows(reports, rows);
  const accounts = readWealthAccounts(db, planConfig);
  const transfers = annualTransfers(db, from, end, reports, result);
  const debt = annualDebtService(db, observed, { today: dates.parseIso(end), ab: planConfig,
    contractsDoc: contractsDoc ?? EMPTY_CONTRACTS, payslipDoc, earliest,
    incomeOf: month => earliest == null || month < earliest ? 0 : reportOf(month).income.receivedRaw });
  const wealth = annualWealth(db, history, year, end, accounts);
  const credit = annualCredit({ db, accounts, from, end, asOf, profiles, planConfig });
  const workTrips = options.includeWorkTrips
    ? require('./viagens.js').workTripBalance(db, {
      from: intDate(window.from), to: intDate(dates.addDays(end, 1)),
    }, planConfig)
    : null;
  const byMonth = new Map(rows.map(row => [row.month, row]));
  return {
    year, asOf, through: end, coverage: { from, days: from ? dates.daysBetween(from, end) + 1 : null,
      startReason: !from ? 'no_history' : from > window.from ? 'year_started_late' : null,
      endReason: window.inProgress ? 'year_in_progress' : null },
    months: window.months.map(month => byMonth.get(month) ?? { month,
      ...annualResult([]), reason: month > end.slice(0, 7) ? 'year_in_progress' : 'no_history' }),
    result, expenses: annualExpenses(expenses, observed),
    ...(options.includeWorkTrips ? { workTrips: workTrips?.hasActivity ? workTrips : null } : {}),
    budget: annualBudget(reports, rows),
    payroll: annualPayroll({ doc: payslipDoc, year, end, asOf, indicators, reports, reportOf, earliest, months: window.months }),
    debt: { ...debt, cost: annualDebtCost(db, from, end, planConfig, contractsDoc), overdraftDays: credit.overdraftDays, overdraftReason: credit.overdraftReason },
    wealth, transfers, health: annualHealth(result, rows.length,
      rows.length ? reports.reduce((total, report) => total + report.fixos.spent, 0) : null,
      debt, credit, wealth),
  };
}

/** Consulta pública assíncrona. Um contexto pronto evita reler os snapshots do Actual.
 * @param {number} year @param {{asOf?: string, budgetContext?: {snapshots: Map<string, any>}|null, includeWorkTrips?: boolean}} options */
async function fetchAnnualSummary(year, { asOf = dates.isoDateBRT(), budgetContext, includeWorkTrips = false } = {}) {
  const { months, end } = yearWindow(year, asOf);
  const dbPath = findBudgetDbPath();
  let context = budgetContext;
  if (context === undefined) {
    try { context = await loadBudgetContext(months.filter(month => month <= end.slice(0, 7))); }
    catch (error) { warn(`⚠️ contexto de orçamento indisponível: ${errMsg(error)}`); }
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve('./resumo-anual-worker.js'), {
      // A thread de leitura não precisa repetir os preloads do processo chamador.
      execArgv: [], workerData: { year, asOf, dbPath, snapshots: context?.snapshots, includeWorkTrips },
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`annual_summary_worker_exit_${code}`)));
  });
}

module.exports = { fetchAnnualSummary, readAnnualSummary };
