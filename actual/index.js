// @ts-check
'use strict';
// Facade: re-exports the public API from actual/ submodules.
// Explicit list preserves the original encapsulation — internal helpers
// (withDb, SAFE_TXN, _transferExclusionSql, getVerbose, etc.) stay private.
const sdk      = require('./sdk.js');
const budget   = require('./budget.js');
const big4     = require('./big4.js');
const reports  = require('./reports.js');
const emailRaise = require('./email-raise.js');
const insights = require('./insights.js');
const dividasDesatualizadas = require('./dividas-desatualizadas.js');
const dividasCartoes = require('./dividas-cartoes.js');
const historico = require('./historico.js');
const scheduleActions = require('./schedule-occurrences-service.js');
const { fetchScheduleDefinitions } = require('./schedule-definitions.js');
const { fetchScheduleHistory, fetchScheduleHistoryProjected } = require('./schedule-history.js');
const { fetchScheduleDiagnostics } = require('./schedule-diagnostics.js');
const forecast = require('./forecast.js');
const version  = require('./version.js');
const db       = require('./db.js');
const transfers = require('./transfers.js');
const payeeEnrich = require('./payee-enrich.js');
const plano    = require('./plano.js');
const aportes  = require('./aportes.js');
const accountsCheck = require('./accounts-check.js');
const balanceCheck = require('./balance-check.js');
const creditoCurtoPrazo = require('./credito-curto-prazo.js');
const financialProfile = require('./financial-profile.js');
const financialProfileStore = require('./financial-profile-store.js');
const accountInventory = require('./account-inventory.js');
const consentHealth = require('./consent-health.js');
const consentHealthStore = require('./consent-health-store.js');
const bills = require('./bills.js');
const balanceCheckStore = require('./balance-check-store.js');
const saldoBancario = require('./saldo-bancario.js');
const reserva = require('./reserva.js');
const billsStore = require('./bills-store.js');
const installmentsStore = require('./installments-store.js');
const investments = require('./investments.js');
const loans = require('./loans.js');
const loansStore = require('./loans-store.js');
const investmentsStore = require('./investments-store.js');
const budgetSemantics = require('./budget-semantics.js');
const budgetObservability = require('./budget-observability.js');
const concentracao = require('./concentracao.js');
const tendencia = require('./tendencia.js');
const horizonteLongo = require('./horizonte-longo.js');
const weekendSpending = require('./weekend-spending.js');
const moneyCost = require('./custo-dinheiro.js');
const debtService = require('./comprometimento.js');
const recurring = require('./recorrencias.js');
const outliers = require('./fora-do-padrao.js');
const spendFreeDays = require('./dias-sem-gasto.js');
const debtOrReserve = require('./divida-ou-reserva.js');
const parcelas = require('./parcelas.js');
const holerite = require('./holerite.js');
const irpf = require('./irpf.js');

// Os três limites de /api/month-range numa conexão só em produção; se algum
// teste substituiu um dos leitores no facade, respeita os substitutos.
function fetchMonthRangeBounds() {
  const replaced = module.exports.fetchEarliestTxnMonth !== db.fetchEarliestTxnMonth
    || module.exports.fetchLatestTxnMonth !== db.fetchLatestTxnMonth
    || module.exports.readLatestBudgetMonth !== budgetSemantics.readLatestBudgetMonth;
  if (replaced) {
    return {
      earliest: module.exports.fetchEarliestTxnMonth(),
      latest: module.exports.fetchLatestTxnMonth(),
      budgeted: module.exports.readLatestBudgetMonth(),
    };
  }
  return db.fetchMonthRangeBounds();
}

module.exports = {
  // Holerite: API de leitura estável (as features seguintes não leem o store cru)
  payslipsOfMonth:               holerite.payslipsOfMonth,
  payslipsOfYear:                holerite.payslipsOfYear,
  latestMonthly:                 holerite.latestMonthly,
  historySummary:                holerite.historySummary,
  natureTotals:                  holerite.natureTotals,
  monthlyTax:                    irpf.monthlyTax,
  annualAdjustment:              irpf.annualAdjustment,
  assessAnnual:                  irpf.assessAnnual,
  confirmedNatures:              holerite.confirmedNatures,
  fetchFutureInstallments: parcelas.fetchFutureInstallments,
  fetchInstallmentEdit: parcelas.fetchInstallmentEdit,
  fetchInstallmentSources: parcelas.fetchInstallmentSources,
  setInstallmentField: sdk.setInstallmentField,
  setInstallmentNotes: sdk.setInstallmentNotes,
  fetchWeekendSpending: weekendSpending.fetchWeekendSpending,
  fetchMoneyCost: moneyCost.fetchMoneyCost,
  fetchDebtService: debtService.fetchDebtService,
  fetchDebtServiceForMonth: debtService.fetchDebtServiceForMonth,
  readDebtServiceForMonth: debtService.readDebtServiceForMonth,
  fetchRecurring: recurring.fetchRecurring,
  fetchRecurringEvidence: recurring.fetchRecurringEvidence,
  fetchOutliers: outliers.fetchOutliers,
  fetchSpendFreeDays: spendFreeDays.fetchSpendFreeDays,
  fetchDebtOrReserve: debtOrReserve.fetchDebtOrReserve,
  extraordinaryDestination: debtOrReserve.extraordinaryDestination,
  fetchScenarioDebts: debtOrReserve.fetchScenarioDebts,
  // sdk.js
  configure:               sdk.configure,
  clearBudgetCache:        sdk.clearBudgetCache,
  forgetResolvedBudget:    sdk.forgetResolvedBudget,
  loadActualAPI:           sdk.loadActualAPI,
  stabilizeActualAPI:      sdk.stabilizeActualAPI,
  loadActualAPIFromCache:  sdk.loadActualAPIFromCache,
  shutdown:                sdk.shutdown,
  redownloadBudget:        sdk.redownloadBudget,
  refreshBudget:           sdk.refreshBudget,
  fetchBalances:           sdk.fetchBalances,
  runBankSync:             sdk.runBankSync,
  runPluggyBankSync:        sdk.runPluggyBankSync,
  runNonPluggyBankSync:     sdk.runNonPluggyBankSync,
  runBankSyncForAccountId:  sdk.runBankSyncForAccountId,
  applyCategorizations:     sdk.applyCategorizations,
  favorecidoPelasRegras:    sdk.favorecidoPelasRegras,
  setTransactionCategories: sdk.setTransactionCategories,
  setTransactionNotes:      sdk.setTransactionNotes,
  syncBudget:               sdk.syncBudget,
  readCurrentTransactionNote: sdk.readCurrentTransactionNote,
  resolvePayee:             sdk.resolvePayee,
  setTransactionPayee:      sdk.setTransactionPayee,
  skipScheduleNextDate:     sdk.skipScheduleNextDate,
  previewSchedulePay:       sdk.previewSchedulePay,
  payScheduleOccurrence:    sdk.payScheduleOccurrence,
  linkSchedulePayment:      sdk.linkSchedulePayment,
  batchUpdateTransactions:  sdk.batchUpdateTransactions,
  // schedule-occurrences-service.js (registro e divergência das ocorrências)
  skipScheduleOccurrence:        scheduleActions.skipScheduleOccurrence,
  markScheduleOccurrencePaid:    scheduleActions.markScheduleOccurrencePaid,
  linkScheduleOccurrence:        scheduleActions.linkScheduleOccurrence,
  fetchSchedulePaymentCandidates: scheduleActions.fetchSchedulePaymentCandidates,
  fetchOpenScheduleDivergences:  scheduleActions.fetchOpenScheduleDivergences,
  restructureCategories:    sdk.restructureCategories,
  getOnBudgetAccountIds:   sdk.getOnBudgetAccountIds,
  filterOnBudgetAccounts:  sdk.filterOnBudgetAccounts,
  fetchBalancesSplit:      sdk.fetchBalancesSplit,
  fetchBudgetMonths:       sdk.fetchBudgetMonths,
  discoverBudgetData:      sdk.discoverBudgetData,
  _requestReinit:          sdk._requestReinit,
  // transfers.js
  linkSelfTransfers:       transfers.linkSelfTransfers,
  hasUnlinkedSelfTransfers: transfers.hasUnlinkedSelfTransfers,
  listUnlinkedTransfers: transfers.listUnlinkedTransfers,
  // budget.js
  fetchBudgetMonth:            budget.fetchBudgetMonth,
  fetchMonthActivity:          budget.fetchMonthActivity,
  fetchMonthExclusions:        budget.fetchMonthExclusions,
  fetchIncomeBreakdown:        budget.fetchIncomeBreakdown,
  incomeExpectation:           budget.incomeExpectation,
  nextIncomeSchedule:          budget.nextIncomeSchedule,
  resolveSalaryCategoryIds:    budget.resolveSalaryCategoryIds,
  fetchSalaryCategoryIds:      budget.fetchSalaryCategoryIds,
  nextSalarySchedule:          budget.nextSalarySchedule,
  fetchMonthCategorizationRate: budget.fetchMonthCategorizationRate,
  computeDailyBudgetTracking:  budget.computeDailyBudgetTracking,
  fetchDailyBudgetTracking:    budget.fetchDailyBudgetTracking,
  folgaEnd:                    budget.folgaEnd,
  computeDailyBudgetEnvelope:  budget.computeDailyBudgetEnvelope,
  dailyBudgetGoals:            budget.dailyBudgetGoals,
  computeZoneScheduledDebits:  budget.computeZoneScheduledDebits,
  sumScheduledIncome:          budget.sumScheduledIncome,
  // budget-semantics.js
  BUDGET_TABLES:               budgetSemantics.BUDGET_TABLES,
  UnsupportedBudgetModeError: budgetSemantics.UnsupportedBudgetModeError,
  BudgetSnapshotError:         budgetSemantics.BudgetSnapshotError,
  BudgetModeChangedDuringLoadError: budgetSemantics.BudgetModeChangedDuringLoadError,
  readBudgetMode:              budgetSemantics.readBudgetMode,
  budgetTableForMode:          budgetSemantics.budgetTableForMode,
  readRawAllocations:          budgetSemantics.readRawAllocations,
  readLatestBudgetMonth:       budgetSemantics.readLatestBudgetMonth,
  readAllocationStats:         budgetSemantics.readAllocationStats,
  validateActualBudgetMonth:   budgetSemantics.validateActualBudgetMonth,
  normalizeBudgetMonth:        budgetSemantics.normalizeBudgetMonth,
  unavailableBudgetMonth:      budgetSemantics.unavailableBudgetMonth,
  loadBudgetContext:           budgetSemantics.loadBudgetContext,
  buildIncomeExpectation:      budgetSemantics.buildIncomeExpectation,
  publicBudgetObservability:   budgetObservability.publicBudgetObservability,
  // big4.js
  checkBig4ForPrevMonth:       big4.checkBig4ForPrevMonth,
  fetchCurrentMonthBig4Snapshot: big4.fetchCurrentMonthBig4Snapshot,
  fetchBig4History:            big4.fetchBig4History,
  // reports.js
  fetchExecutiveReportData:  reports.fetchExecutiveReportData,
  fetchDailyReportData:      reports.fetchDailyReportData,
  fetchWeeklyReportData:     reports.fetchWeeklyReportData,
  fetchWeeklyReport:         reports.fetchWeeklyReport,
  fetchMonthlyReportExtras:  reports.fetchMonthlyReportExtras,
  fetchMorningBriefingData:  reports.fetchMorningBriefingData,
  fetchDailyTimeline:        reports.fetchDailyTimeline,
  fetchExpenseFlowForMonth:  reports.fetchExpenseFlowForMonth,
  // email-raise.js
  raiseForPeriod:            emailRaise.raiseForPeriod,
  // insights.js
  computeFixedRatio:             insights.computeFixedRatio,
  computeGoalProgress:           insights.computeGoalProgress,
  computeSavingsGoalProgress:    insights.computeSavingsGoalProgress,
  computeReserveHealth:          insights.computeReserveHealth,
  reserveHealthFrom:             insights.reserveHealthFrom,
  detectAchievements:            insights.detectAchievements,
  fetchDebtTimeline:             insights.fetchDebtTimeline,
  detectCashFlowPivots:          insights.detectCashFlowPivots,
  computeIncomeTarget:           insights.computeIncomeTarget,
  countOccurrences:              insights.countOccurrences,
  fetchAvgMonthlySpending:       insights.fetchAvgMonthlySpending,
  computeSpendConcentration:     concentracao.computeSpendConcentration,
  computeSpendTrend:             tendencia.computeSpendTrend,
  computeLongHorizon:           horizonteLongo.computeLongHorizon,
  fetchCategorizationHistory:    insights.fetchCategorizationHistory,
  checkStaleAccounts:            insights.checkStaleAccounts,
  isOpenOnBudgetAccount:         insights.isOpenOnBudgetAccount,
  fetchManualDebtFreshness:      dividasDesatualizadas.fetchManualDebtFreshness,
  readManualDebtFreshness:       dividasDesatualizadas.readManualDebtFreshness,
  buildDebtSection:              dividasCartoes.buildDebtSection,
  fetchDebtSection:              dividasCartoes.fetchDebtSection,
  hasOpenContract:               dividasCartoes.hasOpenContract,
  buildDaySummary:               insights.buildDaySummary,
  extractUncategorized:          insights.extractUncategorized,
  flattenTransactions:           insights.flattenTransactions,
  fetchTodayTransactions:        insights.fetchTodayTransactions,
  fetchMonthTransactions:        insights.fetchMonthTransactions,
  fetchEditLock:             insights.fetchEditLock,
  fetchEditLockCode:         insights.fetchEditLockCode,
  fetchEditLockCodes:        insights.fetchEditLockCodes,
  readTransactionNotes:      insights.readTransactionNotes,
  fetchNoteRows:             insights.fetchNoteRows,
  fetchNoteRow:              insights.fetchNoteRow,
  fetchUncategorizedTransactions: insights.fetchUncategorizedTransactions,
  fetchCurrentMonthUncategorized: insights.fetchCurrentMonthUncategorized,
  fetchPayeeReviewContext: insights.fetchPayeeReviewContext,
  fetchCategoryCatalog:          insights.fetchCategoryCatalog,
  fetchPayeeCatalog:             insights.fetchPayeeCatalog,
  buildNetWorthSnapshot:         insights.buildNetWorthSnapshot,
  buildClosedNetWorthSnapshot:   require('./resumo-anual-patrimonio.js').buildClosedNetWorthSnapshot,
  computeOneMonthAhead:          insights.computeOneMonthAhead,
  fetchAccountsReport:           insights.fetchAccountsReport,
  fetchAccountStatementPage:    insights.fetchAccountStatementPage,
  fetchCardCyclePurchases:       insights.fetchCardCyclePurchases,
  fetchClosedBillTotals:         insights.fetchClosedBillTotals,
  fetchMonthlySpendingReport:    insights.fetchMonthlySpendingReport,
  computeEffectiveIncome:        insights.computeEffectiveIncome,
  buildAllocationSummary:        insights.buildAllocationSummary,
  computeSavingsRate:            insights.computeSavingsRate,
  computeSavingsRateTarget:      insights.computeSavingsRateTarget,
  computeSavingsRateWithPayroll: insights.computeSavingsRateWithPayroll,
  fetchAllocSplit:               insights.fetchAllocSplit,
  computePredictiveAlerts:           insights.computePredictiveAlerts,
  computeEnvelopePredictiveAlerts:   insights.computeEnvelopePredictiveAlerts,
  fetchCategoryHistoryForPrediction: insights.fetchCategoryHistoryForPrediction,
  fetchAnnualSummary: require('./resumo-anual.js').fetchAnnualSummary,
  // historico.js
  fetchHistorico:       historico.fetchHistorico,
  fetchHistoricoCompleto: historico.fetchHistoricoCompleto,
  fetchReservaBalanceHistory: historico.fetchReservaBalanceHistory,
  fetchMonthSummary:    historico.fetchMonthSummary,
  fetchProjecaoCaixa:   historico.fetchProjecaoCaixa,
  fetchKnownCashEvents: historico.fetchKnownCashEvents,
  fetchAccountCashEvents: historico.fetchAccountCashEvents,
  fetchScheduleDefinitions,
  fetchScheduleHistory,
  fetchScheduleHistoryProjected,
  fetchScheduleDiagnostics,
  fetchPendingMonthSchedules: historico.fetchPendingMonthSchedules,
  fetchMonthKnownEvents: require('./cash-events.js').fetchMonthKnownEvents,
  fetchScheduleOccurrences: require('./cash-events.js').fetchScheduleOccurrences,
  fetchContributionCategoryIds: require('./cash-events.js').fetchContributionCategoryIds,
  fetchForecastBalance: require('./saldo-previsto.js').fetchForecastBalance,
  fetchOverdueSchedules: historico.fetchOverdueSchedules,
  fetchTodaySchedules:  historico.fetchTodaySchedules,
  fetchMonthlyProjection: historico.fetchMonthlyProjection,
  fetchProjecaoMes:     historico.fetchProjecaoMes,
  fetchScheduleCategories: historico.fetchScheduleCategories,
  fetchScheduleAccounts: historico.fetchScheduleAccounts,
  fetchXfersFlowHistory: historico.fetchXfersFlowHistory,
  fetchCashOpeningBalance: historico.fetchCashOpeningBalance,
  fetchCashBalanceHistory: historico.fetchCashBalanceHistory,
  fetchOffBudgetProjectionInputs: historico.fetchOffBudgetProjectionInputs,
  fetchFinancialPosition: require('./position.js').fetchFinancialPosition,
  fetchAccountBalanceByRole: require('./position.js').fetchAccountBalanceByRole,
  // forecast.js
  fetchBudgetForecastData: forecast.fetchBudgetForecastData,
  forecastWindowMonths:    forecast.forecastWindowMonths,
  PAGE_WINDOW:             forecast.PAGE_WINDOW,
  backtestForecast:        require('./backtest.js').backtestForecast,
  shapeForecastForWeb:     forecast.shapeForecastForWeb,
  forecastMonthBreakdown:  forecast.forecastMonthBreakdown,
  essentialResidual:      forecast.essentialResidual,
  fetchEssentialResidual: forecast.fetchEssentialResidual,
  computeForecastDivergences: forecast.computeForecastDivergences,
  computeFundingDivergences: forecast.computeFundingDivergences,
  computeNetWorthProjection: forecast.computeNetWorthProjection,
  // version.js
  checkServerCompat:       version.checkServerCompat,
  isApiVersionPublished:   version.isApiVersionPublished,
  repairSdkVersion:        version.repairSdkVersion,
  refreshContainerSdk:     version.refreshContainerSdk,
  containerSdkMismatch:    version.containerSdkMismatch,
  // db.js
  fetchEarliestTxnMonth:   db.fetchEarliestTxnMonth,
  fetchLatestTxnMonth:     db.fetchLatestTxnMonth,
  fetchMonthRangeBounds:   fetchMonthRangeBounds,
  probeDb:                 db.probeDb,
  filterExistingTransactionIds: db.filterExistingTransactionIds,
  // plano.js
  WARN_APPROACH_RATIO:     plano.WARN_APPROACH_RATIO,
  WARN_MARGIN_PP:          plano.WARN_MARGIN_PP,
  resolvePillarTarget:     plano.resolvePillarTarget,
  resolveIncomeBasis:      plano.resolveIncomeBasis,
  isKnownIncomeBasis:      plano.isKnownIncomeBasis,
  resolveClassification:   plano.resolveClassification,
  evaluatePillar:          plano.evaluatePillar,
  buildAccountFlow:        plano.buildAccountFlow,
  REGULAR_PAYSLIP_TYPES:   plano.REGULAR_PAYSLIP_TYPES,
  EXTRAORDINARY_SPLIT_DEFAULT: plano.EXTRAORDINARY_SPLIT_DEFAULT,
  payslipCreditMonth:      plano.payslipCreditMonth,
  buildPayrollMonth:       plano.buildPayrollMonth,
  payrollRubrics:          plano.payrollRubrics,
  allocateExtraordinary:   plano.allocateExtraordinary,
  // aportes.js
  scheduledAportesForMonth: aportes.scheduledAportesForMonth,
  aporteTargets:            aportes.aporteTargets,
  resolveAporteCategoryIds: aportes.resolveAporteCategoryIds,
  aporteSchedulesPresent:   aportes.aporteSchedulesPresent,
  // payee-enrich.js
  extractPayeeCandidates:  payeeEnrich.extractPayeeCandidates,
  applyPayeeSuggestions:   payeeEnrich.applyPayeeSuggestions,
  // accounts-check.js
  checkAccountConfig:      accountsCheck.checkAccountConfig,
  describeAccountConfig:   accountsCheck.describeAccountConfig,
  // balance-check.js
  listPluggyAccounts:      balanceCheck.listPluggyAccounts,
  deferredBalanceAccounts: balanceCheck.deferredBalanceAccounts,
  checkBalanceDrift:       balanceCheck.checkBalanceDrift,
  describeBalanceDrift:    balanceCheck.describeBalanceDrift,
  describeDeferredDrift:   balanceCheck.describeDeferredDrift,
  // credito-curto-prazo.js
  computeCreditShortTermMonth: creditoCurtoPrazo.computeCreditShortTermMonth,
  fetchCreditShortTermMonth:   creditoCurtoPrazo.fetchCreditShortTermMonth,
  fetchLast30dUsage:           creditoCurtoPrazo.fetchLast30dUsage,
  dailyBalances:               creditoCurtoPrazo.dailyBalances,
  // financial-profile.js
  normalizeFinancialProfile: financialProfile.normalizeFinancialProfile,
  resolveFinancialProfile:   financialProfile.resolveFinancialProfile,
  resolveFinancialProfiles:  financialProfile.resolveFinancialProfiles,
  publicFinancialProfile:    financialProfile.publicFinancialProfile,
  // financial-profile-store.js
  financialProfileStore: financialProfileStore.financialProfileStore,
  // account-inventory.js
  buildAccountInventory: accountInventory.buildAccountInventory,
  pendingAccounts:       accountInventory.pendingAccounts,
  suggestedPapel:        accountInventory.suggestedPapel,
  // consent-health.js
  normalizeConsentStatus: consentHealth.normalizeConsentStatus,
  EXPIRY_WARNING_DAYS:    consentHealth.EXPIRY_WARNING_DAYS,
  carryAuthorization:     consentHealth.carryAuthorization,
  isSuspectEmpty:         consentHealth.isSuspectEmpty,
  publicConsentStatus:    consentHealth.publicConsentStatus,
  filterLiveConsentStatuses: consentHealth.filterLiveConsentStatuses,
  consentHealthStore:     consentHealthStore.consentHealthStore,
  // bills.js
  normalizeBill:     bills.normalizeBill,
  openBillWindow:    bills.openBillWindow,
  openBillClosingWindow: bills.openBillClosingWindow,
  billDueAfter:      bills.billDueAfter,
  reconcileBill:     bills.reconcileBill,
  publicBill:        bills.publicBill,
  latestBillBalance: bills.latestBillBalance,
  revolvingCards:    bills.revolvingCards,
  closedBillCards:   bills.closedBillCards,
  upcomingCardBills: bills.upcomingCardBills,
  // reserva.js
  reserveLiquidity:      reserva.reserveLiquidity,
  fetchReserveLiquidity: reserva.fetchReserveLiquidity,
  STALE_AFTER_DAYS:      reserva.STALE_AFTER_DAYS,
  // saldo-bancario.js
  fetchAccountCash: saldoBancario.fetchAccountCash,
  WINDOW_DAYS:      saldoBancario.WINDOW_DAYS,
  // balance-check-store.js
  createBalanceCheckStore: balanceCheckStore.createBalanceCheckStore,
  balanceCheckStore:       balanceCheckStore.balanceCheckStore,
  closedBillWindow:  bills.closedBillWindow,
  REVOLVING_GRACE_DAYS: bills.REVOLVING_GRACE_DAYS,
  // loans.js
  normalizeLoan:     loans.normalizeLoan,
  filterActiveLoans: loans.filterActiveLoans,
  suggestLoanMatch:  loans.suggestLoanMatch,
  isKnownLoanId:     loans.isKnownLoanId,
  buildDebtsView:    loans.buildDebtsView,
  publicLoan:        loans.publicLoan,
  // investments.js
  normalizeInvestment:    investments.normalizeInvestment,
  buildInvestmentSummary: investments.buildInvestmentSummary,
  reconcileInvestmentAccount:  investments.reconcileInvestmentAccount,
  fetchAccountLedgerBalance:   investments.fetchAccountLedgerBalance,
  suggestInvestmentItemLink:   investments.suggestInvestmentItemLink,
  buildInvestmentsView:        investments.buildInvestmentsView,
  buildInvestmentsViewLive:    investments.buildInvestmentsViewLive,
  publicInvestmentAccountView: investments.publicInvestmentAccountView,
  // bills-store.js
  billsStore: billsStore.billsStore,
  // installments-store.js
  installmentsStore: installmentsStore.installmentsStore,
  // loans-store.js
  loansStore: loansStore.loansStore,
  // investments-store.js
  investmentsStore: investmentsStore.investmentsStore,
};
