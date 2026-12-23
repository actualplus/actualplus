'use strict';
// @ts-check
// Dados dos sete e-mails das capturas, pelas MESMAS funções que o pipeline usa
// (`orchestration/pipeline.js`), cada um no dia em que sai: o matinal em 12/06,
// o diário na noite de 11/06, o semanal em 07/06 e os mensais (Executivo, Plano
// Consciente, Orçado vs Realizado) no dia 1º de junho, sobre maio fechado.

const A = require('../../../actual');
const config = require('../../../config/config.js');
const { big4Cfg } = require('../../../config/big4.js');
const { aporteAccountNames } = require('../../../actual/accounts.js');
const { loadBudgetContext } = require('../../../actual/budget-semantics.js');
const dates = require('../../../lib/dates.js');

const MONTHLY_SEND = new Date('2026-06-01T08:00:00');

/** @param {string} month */
async function _snapshot(month) {
  return (await loadBudgetContext([month])).snapshots.get(month) || null;
}

/** Agenda do dia: os blocos que `doScheduleCheck`, `doDailyBudget` e `doPredictiveAlerts` preparam. */
async function morning() {
  const month = dates.monthKey();
  const snapshot = await _snapshot(month);
  const raw = (await loadBudgetContext([month])).rawByMonth.get(month);
  const spending = A.fetchMonthlySpendingReport(month, undefined, A.sumScheduledIncome(A.fetchPendingMonthSchedules()),
    { budgetSnapshot: snapshot });
  const { onBudget, creditCards, loans, foreign, favorites, accountBalances } = A.fetchMorningBriefingData([]);
  const today = await A.fetchTodaySchedules();
  return {
    date: dates.isoDate(new Date()),
    schedules: today.map((/** @type {any} */ s) => ({ name: s.name, amount: s.amount, paid: s.paid })),
    overdueSchedules: await A.fetchOverdueSchedules(),
    closedBillCards: [],
    onBudgetBalances: onBudget, overdraftInUse: [], creditCardInUse: [], creditCardBalances: creditCards,
    loanBalances: loans, foreignBalances: foreign, favoriteBalances: favorites, accountBalances,
    dailyBudget: A.fetchDailyBudgetTracking(A.dailyBudgetGoals(spending)),
    predictiveAlerts: A.computePredictiveAlerts(raw, new Date(), A.fetchCategoryHistoryForPrediction()),
    overBudget: spending?.overBudget ?? { total: 0, categories: [] },
    budgetMode: 'tracking',
    dataNotice: { pluggyStale: false, late: false },
  };
}

/** Resumo diário de `date` e semanal até `date`. @param {'daily'|'weekly'} variant @param {string} date */
async function period(variant, date) {
  const snapshot = await _snapshot(date.slice(0, 7));
  return variant === 'daily'
    ? A.fetchDailyReportData(date, big4Cfg(), { budgetSnapshot: snapshot })
    : A.fetchWeeklyReportData(date, big4Cfg(), { budgetSnapshot: snapshot });
}

/** Executivo de maio, com os extras do fechamento (`doMonthlyReport` + `doExecutiveReport`). */
async function executive() {
  const months = ['2026-05', '2026-06'];
  const context = await loadBudgetContext(months);
  const extras = await A.fetchMonthlyReportExtras({
    ...big4Cfg(),
    investmentTarget: config.actualBudget.investmentTarget,
    savingsTarget: config.actualBudget.savingsTarget,
    reserveTargetMonths: config.actualBudget.reserveTargetMonths,
    budgetContextByMonth: context.snapshots,
  });
  const names = aporteAccountNames();
  const data = A.fetchExecutiveReportData(2026, 5, {
    investmentAccountName: names.investmentName, savingsAccountName: names.savingsName,
    budgetSnapshot: context.snapshots.get('2026-05') || null,
  });
  const { onBudget, offBudget } = await A.fetchBalancesSplit();
  const { loadState } = require('../../../lib/state.js');
  return {
    ...data,
    big4: extras.big4, fixedRatio: extras.fixedRatio, reserveHealth: extras.reserveHealth,
    recurring: extras.recurring, achievements: extras.achievements,
    goalProgress: extras.goalProgress, savingsGoalProgress: extras.savingsGoalProgress,
    // O relatório é do mês fechado: a referência é o último dia de maio, senão
    // o "mês anterior" do patrimônio seria o próprio maio (delta zero).
    netWorth: A.buildNetWorthSnapshot(onBudget, offBudget, loadState().netWorthHistory,
      new Date('2026-05-31T23:00:00')),
  };
}

/** Plano Consciente: 12 meses fechados e a saúde da reserva (`sendBig4ReportEmail`). */
async function big4() {
  const months = Array.from({ length: 12 }, (_, i) => dates.monthKey(dates.monthsAgo(new Date(), 12 - i)));
  const history = await A.fetchBig4History(12, big4Cfg(), {
    includeCurrentMonth: false, budgetContextByMonth: (await loadBudgetContext(months)).snapshots,
  });
  const reserveHealth = await A.computeReserveHealth({
    savingsAccountName: aporteAccountNames().savingsName,
    avgSpending: A.fetchAvgMonthlySpending(config.limits.avgSpendingMonths),
    reserveTargetMonths: config.actualBudget.reserveTargetMonths,
  });
  return { ...history, reserveHealth };
}

/** Orçado vs Realizado de maio (`sendMonthlySpendingReportEmail`). */
async function monthlySpending() {
  return A.fetchMonthlySpendingReport('2026-05', undefined, 0, { budgetSnapshot: await _snapshot('2026-05') });
}

/** Orçamento e projeção: a mesma leitura do registro de projeções emitidas. */
async function budgetForecast() {
  const { fetchForecastWithContext } = require('../../../actual/projecao-emitida.js');
  return (await fetchForecastWithContext(() => {})).data;
}

/**
 * Os e-mails mensais saem no dia 1º, sobre o mês fechado: leem o banco de 31/05.
 * @param {(when: Date, fn: () => any) => Promise<any>} at
 * @param {{closedDbPath: string, useBudgetDatabase: (database: string, fn: () => any) => any}} options
 */
async function emailData(at, { closedDbPath, useBudgetDatabase }) {
  /** @param {() => any} fn */
  const closed = fn => useBudgetDatabase(closedDbPath, fn);
  return {
    morning: await morning(),
    daily: await at(new Date('2026-06-11T22:00:00'), () => period('daily', '2026-06-11')),
    weekly: await at(new Date('2026-06-07T22:00:00'), () => period('weekly', '2026-06-07')),
    executive: await at(MONTHLY_SEND, () => closed(executive)),
    big4: await at(MONTHLY_SEND, () => closed(big4)),
    dashboard: await at(MONTHLY_SEND, () => closed(monthlySpending)),
    forecast: await budgetForecast(),
  };
}

module.exports = { emailData };
