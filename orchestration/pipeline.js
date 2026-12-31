// @ts-check
'use strict';

const config = require('../config/config.js');
const { appVersion } = require('../lib/server-build.js');
const { llmConfigured } = require('../integrations/llm/providers.js');
const { big4Cfg } = require('../config/big4.js');
const { aporteAccountNames } = require('../actual/accounts.js');
const { cardLimitLogLine } = require('../actual/card-numbers.js');
const {
  out, log, warn, errMsg, formatAmount, accountCurrency,
  loadState, saveState, isFirstRunOfDay, markDayRun,
  markPluggySyncSuccess, markPluggyConnectionFailure,
  markBudgetDownloadRun, markBudgetDownloadFailure,
  isBankQuietHours,
  shouldEmitWeeklyReport, markWeeklyReportSent,
  closedReportPeriod, initPeriodicEmails, dueReportPeriod, markReportPeriodSent,
  shouldSendDailyEmail, markDailyEmailSent,
  shouldSendMorningBriefing, markMorningBriefingSent,
  isReportLate, computeMissedReports, shouldNotifyMissedReports, markMissedReportsNotified,
  buildMonthlyReport, buildWeeklyReport, todayStr,
  buildSyncFingerprint, fingerprintDiff: _fingerprintDiff,
  classifyNegativeAccounts,
  openFinanceMonthsToExtract, openFinanceBackfillMonths,
  wantsChannel,
  shouldSendVersionMismatchAlert, markVersionMismatchAlerted,
  shouldSendAccountConfigAlert, markAccountConfigAlerted,
  shouldSendBalanceDriftAlert, markBalanceDriftSeen, markBalanceDriftAlerted,
  newImportIntegrityKeys, markImportIntegrityKeys,
  shouldSendInvestmentDriftAlert, markInvestmentDriftSeen, markInvestmentDriftAlerted,
  shouldSendCapturaSemParAlert, markCapturaSemParAlerted,
  shouldAutoRepairSdk, markSdkAutoRepairAttempted,
  buildAlertFingerprint, alertTypesChanged, alertFingerprintAfterDelivery,
  loadPreferences,
} = require('../lib/utils.js');
const { fmtMultiple } = require('../lib/format-shared.js');
const { overdraftInUseAccounts } = require('../lib/alert-types.js');
const {
  runBankSync, runPluggyBankSync, runNonPluggyBankSync, runBankSyncForAccountId,
  refreshBudget, fetchBalances,
  getOnBudgetAccountIds, filterOnBudgetAccounts,
  checkStaleAccounts,
  fetchManualDebtFreshness,
  checkServerCompat, isApiVersionPublished, repairSdkVersion,
  checkAccountConfig, describeAccountConfig,
  listPluggyAccounts, deferredBalanceAccounts, checkBalanceDrift, describeBalanceDrift,
  describeDeferredDrift,
  normalizeFinancialProfile, resolveFinancialProfiles, financialProfileStore,
  fetchTodaySchedules, fetchOverdueSchedules,
  fetchDebtTimeline, detectCashFlowPivots, computeIncomeTarget,
  fetchIncomeBreakdown, fetchMonthExclusions, nextIncomeSchedule,
  fetchTodayTransactions, buildDaySummary, extractUncategorized,
  applyCategorizations,
  linkSelfTransfers,
  fetchOutliers,
  fetchMonthCategorizationRate,
  loadBudgetContext, buildIncomeExpectation,
  fetchPendingMonthSchedules, sumScheduledIncome, computeSavingsRate,
  fetchDailyBudgetTracking, computeDailyBudgetEnvelope, dailyBudgetGoals,
  fetchMonthlyReportExtras, fetchExecutiveReportData, fetchWeeklyReport,
  fetchDailyReportData, fetchWeeklyReportData,
  fetchMorningBriefingData,
  fetchBig4History,
  fetchMonthlySpendingReport,
  fetchAvgMonthlySpending,
  computeReserveHealth,
  buildClosedNetWorthSnapshot,
  shutdown,
  computePredictiveAlerts,
  computeEnvelopePredictiveAlerts,
  fetchCategoryHistoryForPrediction,
  filterExistingTransactionIds,
  hasUnlinkedSelfTransfers,
  normalizeConsentStatus, carryAuthorization, isSuspectEmpty, consentHealthStore,
  normalizeBill, revolvingCards, closedBillCards, fetchClosedBillTotals, billsStore, balanceCheckStore,
  fetchInstallmentSources, installmentsStore,
  normalizeLoan, filterActiveLoans, loansStore,
  normalizeInvestment, buildInvestmentsViewLive, investmentsStore,
} = require('../actual');
const { fetchForecastWithContext, recordEmittedForecast } = require('../actual/projecao-emitida.js');
const { inspectLocalImports, alertableAnomalies, anomalyKey, describeAlertableAnomalies, reconcilePluggyImports,
  fingerprint: importIntegrityFingerprint } = require('../actual/import-reconciliation.js');
const { suggestCategories, generateReading } = require('../integrations/llm');
const { recordAiCategorizations } = require('../actual/import-rules');
const { criarAuditoriaDaAutomacao, registrarAutomacoesDaImportacao, registrarAutomacoesDaIA } =
  require('../actual/automacao-trace.js');
const { evaluateOutage, formatOutageDuration } = require('./pluggy-outage.js');
const { resolvePluggyItems } = require('../pluggy/items.js');
const {
  agruparItens, itensDistintos, itensParaVinculo, ehEspelho,
} = require('../pluggy/conexoes.js');
const { atualizarContas } = require('../pluggy/contas.js');
const { fetchItemStatus, fetchItemConsents, fetchItemAuthorization, fetchOwnAuthorization } = require('../pluggy/consents.js');
const { fetchAccountBills } = require('../pluggy/bills.js');
const { fetchInstallmentDetails } = require('../pluggy/transactions.js');
const { fetchItemLoans } = require('../pluggy/loans.js');
const { fetchItemInvestments } = require('../pluggy/investments.js');
const { fetchItemIdentity } = require('../pluggy/identity.js');
const { extractCandidateDocuments, buildIdentityCandidatesView } = require('../actual/identity.js');
const { identityStore } = require('../actual/identity-store.js');
const { fetchIndicators, coversCatalog, buildMacroAlerts } = require('../actual/indicadores.js');
const { indicadoresStore } = require('../actual/indicadores-store.js');
const { refreshHolidays } = require('../integrations/anbima/feriados.js');
const { refreshBancosBcb } = require('../integrations/bcb/bancos.js');
const { fetchPluggyAccounts } = require('../pluggy/balances.js');
const { mergeFinancialProfileBatch } = require('../actual/financial-profile-store.js');
const {
  buildAlertNotification, buildAlertNotifications, buildNewTxnsNotification, buildDebtCorrectionNotification,
  sendPushover, sendErrorAlert, ALERT_SOUND,
} = require('../integrations/notify.js');
const { broadcastWebPush, isConfigured: webPushConfigured } = require('../integrations/webpush');
const notificationHistory = require('../lib/notification-history.js');
const notificationEvents = require('../lib/notification-events.js');
const dates = require('../lib/dates.js');
const { alertBadgeCount } = require('../web/dashboard-model.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { emailLocaleContext } = require('../email/context.js');

/** Alertas operacionais localizados; o texto é resolvido antes do envio para
 * preservar o contrato de `sendErrorAlert(title, message)` e os testes que o
 * substituem. O gate/fingerprint continua no chamador. */
let _alertContextCache = null;
function _alertContext() {
  const locale = config.localization?.locale === 'en' ? 'en' : 'pt-BR';
  if (!_alertContextCache || _alertContextCache.locale !== locale) {
    _alertContextCache = { locale, context: createLocaleContext(locale) };
  }
  return _alertContextCache.context;
}
/** @param {string} key @param {Record<string, any>} [values] */
function _alertText(key, values) { return _alertContext().t('notifications:errors.' + key, values); }

/** Marca a fonte de um alerta como lida neste tick. Só a leitura bem-sucedida
 * entra: ausência por falha não pode resolver a ocorrência no histórico.
 * @param {any} ctx @param {string} type */
function _markAlertSource(ctx, type) {
  if (!ctx.alertChecks) ctx.alertChecks = {};
  ctx.alertChecks[type] = true;
}

/** Registro de entrega no histórico do sino. Falha aqui é acessório: nunca
 * pode interromper o push/e-mail que já saiu. */
function _recordPushEvent(/** @type {any} */ event) {
  try { notificationHistory.record({ ...event, channel: 'push' }); }
  catch (e) { warn(`⚠️  histórico do sino (push) indisponível: ${errMsg(e)}`); }
}

/** Um push por tipo pode representar várias contas: fatura e dívida entram no
 * histórico uma vez por conta, com a mesma chave da linha do sino. */
function _recordPushType(/** @type {string} */ type, /** @type {any} */ ctx,
  /** @type {ReturnType<typeof createLocaleContext>} */ context) {
  for (const event of notificationEvents.alertDeliveryEvents(type, ctx, context)) {
    _recordPushEvent(event);
  }
}

/** @param {Date} now */
function billOverdraftMonths(now) {
  const current = dates.monthKey(now);
  return [current, dates.addMonths(current + '-01', -1).slice(0, 7)];
}

/** Pagamentos de fatura dos dois últimos meses e parcelamentos do mês atual.
 * @param {any} ctx @param {(month: string) => any} [fetchCredit] */
function _markCreditSignals(ctx, fetchCredit, now = new Date()) {
  fetchCredit ??= month => require('../actual/credito-curto-prazo.js').fetchCreditShortTermMonth(month, { now });
  ctx.billPaidOverdraft = [];
  ctx.billInstallmentInterest = [];
  const [current, previous] = billOverdraftMonths(now);
  let paymentsChecked = true;
  for (const month of [current, previous]) {
    try {
      const credito = fetchCredit(month);
      const pagamento = credito?.pagamentoFaturaChequeEspecial;
      if (pagamento?.ocorreu === true) ctx.billPaidOverdraft.push(...pagamento.ocorrencias);
      if (typeof pagamento?.ocorreu !== 'boolean' || pagamento.motivo) paymentsChecked = false;

      const parcelamento = credito?.sinais?.parcelamentoFatura;
      if (month !== current || typeof parcelamento?.ocorreu !== 'boolean') continue;
      if (parcelamento.ocorreu) ctx.billInstallmentInterest = parcelamento.ocorrencias || [{ id: 'parcelamento-fatura' }];
      _markAlertSource(ctx, 'bill-installment');
    } catch {
      paymentsChecked = false;
    }
  }
  if (paymentsChecked) _markAlertSource(ctx, 'bill-overdraft');
}

/** Reconcilia os alertas de push pelas condições de origem do tick. Fonte que
 * não foi lida não entra em `checked` e, portanto, não resolve nada. */
function _reconcileAlertHistory(/** @type {any} */ ctx) {
  try { notificationHistory.reconcile(notificationEvents.alertConditionSnapshot(ctx)); }
  catch (e) { warn(`⚠️  histórico do sino (conciliação) indisponível: ${errMsg(e)}`); }
}

/** Publicação de relatório por e-mail. A chave inclui a data: reenvio no mesmo
 * dia atualiza a linha; a edição do dia seguinte é outro evento. */
function _recordReportEmail(/** @type {string} */ id, /** @type {{date?: string, href?: string, pillars?: any}} */ opts = {}) {
  try {
    notificationHistory.record({
      ...notificationEvents.reportEvent(id, {
        context: _alertContext(),
        date: opts.date ?? todayStr(),
        href: opts.href,
        pillars: opts.pillars,
      }),
      channel: 'email',
    });
  } catch (e) { warn(`⚠️  histórico do sino (e-mail) indisponível: ${errMsg(e)}`); }
}
/** Carimbo dos alertas operacionais no idioma capturado.
 * @param {ReturnType<typeof createLocaleContext>} context @returns {string} */
function _alertTimestamp(context) {
  return new Date().toLocaleString(context.formatLocale, {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
  });
}
/** Linhas de falha com o fallback no idioma do alerta.
 * @param {Array<{name: string, error?: string|null}>} failures
 * @param {ReturnType<typeof createLocaleContext>} context @returns {string[]} */
function _localizedFailureLines(failures, context) {
  const unknown = context.t('notifications:errors.unknownError');
  return failures.map(f => `• ${f.name} — ${f.error || unknown}`);
}
/** Linhas dos relatórios diários perdidos, no idioma do alerta.
 * @param {Array<{key: string, missedDays: number, lastSent: string|null}>} missed
 * @param {ReturnType<typeof createLocaleContext>} context @returns {string[]} */
function _localizedMissedReportLines(missed, context) {
  return missed.map(m => {
    const labelKey = m.key === 'lastMorningBriefing' ? 'morning' : 'daily';
    const label = context.t('notifications:errors.missedReports.' + labelKey);
    return `• ${context.t('notifications:errors.missedReports.line', {
      label, count: m.missedDays,
      date: m.lastSent ? context.fmt.fmtDayMonth(m.lastSent) : '—',
    })}`;
  });
}
/** @param {string} titleKey @param {string} bodyKey @param {Record<string, any>} [values] */
async function _sendLocalizedAlert(titleKey, bodyKey, values = {}) {
  return sendErrorAlert(_alertText(titleKey, values), _alertText(bodyKey, values));
}

let DRY_RUN = false;
let SKIP_SYNC = false;
let FORCE = false;
let FORCE_MORNING = false;
let FORCE_MONTHLY = false;
let FORCE_BUDGET = false;
let FORCE_DAILY = false;
let FORCE_WEEKLY = false;
let NO_NOTIFY = false;
let ANY_EMAIL_FLAG = false;
/** @type {string[]} */
let REQUESTED_EMAILS = [];
let MORNING_ONLY = false;
const PIPELINE_VERSION = appVersion();

/** Trace das automações do tick; criado na primeira fase que precisa dele. */
function _traceAutomacao(ctx) {
  if (!ctx.automacaoTrace) {
    ctx.automacaoTrace = criarAuditoriaDaAutomacao({
      habilitado: !DRY_RUN, gatilho: FORCE ? 'manual' : 'tick',
    });
  }
  return ctx.automacaoTrace;
}

/** Fecha as execuções abertas do tick; falha de registro nunca muda o tick. */
async function doAutomacaoTraceClose(ctx) {
  if (!ctx.automacaoTrace) return;
  try { ctx.automacaoTrace.encerrarTodos(); }
  catch (e) { warn(`⚠️  Trace das automações não encerrado: ${errMsg(e)}`); }
}

/** Trace de uma importação manual/seletiva, fechado na hora (sem IA nesta via). */
function _registrarImportacaoManual(transacoes, gatilho) {
  const trace = criarAuditoriaDaAutomacao({ habilitado: !DRY_RUN, gatilho });
  if (!trace) return;
  registrarAutomacoesDaImportacao(trace, transacoes,
    { versaoPipeline: PIPELINE_VERSION, motivoIaPulado: 'sincronizacao_manual_sem_categorizacao' });
  trace.encerrarTodos();
}

function setFlags(flags) {
  if (flags.DRY_RUN !== undefined) DRY_RUN = flags.DRY_RUN;
  if (flags.SKIP_SYNC !== undefined) SKIP_SYNC = flags.SKIP_SYNC;
  if (flags.FORCE !== undefined) FORCE = flags.FORCE;
  if (flags.FORCE_MORNING !== undefined) FORCE_MORNING = flags.FORCE_MORNING;
  if (flags.FORCE_MONTHLY !== undefined) FORCE_MONTHLY = flags.FORCE_MONTHLY;
  if (flags.FORCE_BUDGET !== undefined) FORCE_BUDGET = flags.FORCE_BUDGET;
  if (flags.FORCE_DAILY !== undefined) FORCE_DAILY = flags.FORCE_DAILY;
  if (flags.FORCE_WEEKLY !== undefined) FORCE_WEEKLY = flags.FORCE_WEEKLY;
  if (flags.NO_NOTIFY !== undefined) NO_NOTIFY = flags.NO_NOTIFY;
  if (flags.ANY_EMAIL_FLAG !== undefined) ANY_EMAIL_FLAG = flags.ANY_EMAIL_FLAG;
  if (flags.REQUESTED_EMAILS !== undefined) REQUESTED_EMAILS = flags.REQUESTED_EMAILS;
  if (flags.MORNING_ONLY !== undefined) MORNING_ONLY = flags.MORNING_ONLY;
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────

async function _reportSnapshots(cached, months) {
  if (months.every(month => cached?.has(month))) return cached;
  try { return (await loadBudgetContext(months)).snapshots; }
  catch (e) {
    warn(`⚠️  Contexto do orçamento do relatório indisponível: ${errMsg(e)}`);
    return cached;
  }
}

function _lastClosedMonth() {
  return closedReportPeriod('monthly', dates.isoDateBRT()).slice(0, 7);
}

async function sendBig4ReportEmail(budgetContextByMonth = null, monthStr = _lastClosedMonth(), through = undefined) {
  const { sendBig4Report } = require('../email');
  // Doze meses fechados, terminando no mês da edição.
  const monthsBack = 12;
  const referenceDate = dates.parseIso(dates.addMonths(monthStr + '-01', 1));
  const months = Array.from({ length: monthsBack }, (_, index) =>
    dates.monthKey(dates.monthsAgo(referenceDate, monthsBack - index)));
  log(`📊 Gerando relatório do Plano Consciente — últimos ${monthsBack} meses fechados...`);

  budgetContextByMonth = await _reportSnapshots(budgetContextByMonth, months);
  const big4History = await fetchBig4History(monthsBack, big4Cfg(), {
    includeCurrentMonth: false, referenceDate, budgetContextByMonth,
  });

  let reserveHealth = null;
  try {
    const avgSpending = fetchAvgMonthlySpending(config.limits.avgSpendingMonths, referenceDate);
    reserveHealth = await computeReserveHealth({
      savingsAccountName:  aporteAccountNames().savingsName,
      avgSpending, through,
      reserveTargetMonths: config.actualBudget.reserveTargetMonths,
    });
  } catch (e) { warn(`⚠️  Reserve health não calculada: ${errMsg(e)}`); }

  if (DRY_RUN) {
    log('📧 [dry-run] Relatório Plano Consciente não enviado.');
  } else {
    await sendBig4Report(config.email, { ...big4History, reserveHealth }, emailLocaleContext());
    _recordReportEmail('big4', { date: monthStr, pillars: big4History.history?.at(-1) });
  }
}

async function sendMonthlySpendingReportEmail(budgetContextByMonth = null, monthStr = _lastClosedMonth()) {
  const { sendMonthlySpendingReport } = require('../email');
  log(`📊 Gerando relatório "Orçado vs Realizado" — ${monthStr}...`);
  const snapshots = await _reportSnapshots(budgetContextByMonth, [monthStr]);
  const budgetSnapshot = snapshots?.get(monthStr) || null;
  const referenceDate = dates.parseIso(dates.addMonths(monthStr + '-01', 1));
  const data = fetchMonthlySpendingReport(monthStr, undefined, 0, { budgetSnapshot, referenceDate });
  if (!DRY_RUN) {
    await sendMonthlySpendingReport(config.email, data, emailLocaleContext());
    _recordReportEmail('spending', { date: monthStr });
  } else {
    log('📧 [dry-run] Relatório de despesas mensais não enviado.');
  }
}

function _attachMonthlyExtras(reportData, monthlyExtras) {
  reportData.big4          = monthlyExtras.big4;
  reportData.fixedRatio    = monthlyExtras.fixedRatio;
  reportData.reserveHealth = monthlyExtras.reserveHealth;
  reportData.avgSpending   = monthlyExtras.avgSpending;
  reportData.recurring     = monthlyExtras.recurring;
  reportData.achievements  = monthlyExtras.achievements;
}

// ─── COLETA DE DADOS ─────────────────────────────────────────────────────────

// Alinha o SDK instalado à versão do sync-server para o daemon voltar a
// sincronizar sem esperar deploy. É paliativo com prazo: `npm ci --omit=dev` do
// próximo deploy reverte para o pin do repositório — por isso os dois alertas
// terminam pedindo o bump em git. Orquestração pura: decide nada, só encadeia
// módulo, log e ctx.
async function _autoRepairSdk(ctx, compat, pair) {
  const target = compat.serverVersion;
  if (!(await isApiVersionPublished(target))) {
    warn(`   Auto-reparo do SDK pulado: @actual-app/api@${target} não está publicado no npm`);
    return;
  }
  markSdkAutoRepairAttempted(pair);
  log(`   🔧 Alinhando SDK local para ${target}...`);
  const repair = await repairSdkVersion(target);
  if (!repair.ok) {
    warn(`   Auto-reparo do SDK falhou: ${repair.error}`);
    if (!NO_NOTIFY) {
      await _sendLocalizedAlert('autoRepairFailed.title', 'autoRepairFailed.body', {
        from: compat.apiVersion, to: target, error: repair.error,
      });
    }
    return;
  }
  log(`   ✅ SDK alinhado para ${repair.installedVersion} — reiniciando para carregar`);
  ctx.restartRequested = { reason: `SDK realinhado ${compat.apiVersion} → ${repair.installedVersion}` };
  if (!NO_NOTIFY) {
    await _sendLocalizedAlert('sdkAligned.title', 'sdkAligned.body', {
      from: compat.apiVersion, to: repair.installedVersion,
    });
  }
}

/** refreshBudget carimbando o orçamento no menu "Atualizar" (dry-run não grava). */
async function _refreshBudget() {
  try {
    await refreshBudget();
    if (!DRY_RUN) markBudgetDownloadRun();
  } catch (e) {
    if (!DRY_RUN) markBudgetDownloadFailure(errMsg(e));
    throw e;
  }
}

/**
 * Contas do orçamento ligadas à Pluggy, ou null quando a leitura falha.
 * A falha é avisada e a classificação segue só pela lista configurada.
 */
function _readPluggyAccounts() {
  try { return listPluggyAccounts(); }
  catch (e) {
    warn('AB Pluggy accounts error: ' + errMsg(e));
    return null;
  }
}

/**
 * Decide o provedor da conta que falhou: Pluggy se ela está em `listPluggyAccounts()`
 * (id ou nome) ou na lista configurada em `config.pluggy.accounts`. Qualquer outra
 * falha (SimpleFIN etc.) segue para o aviso imediato.
 * @param {Array<{id: string, name: string}>|null} accountsInBudget
 * @returns {(failure: {name: string, id?: string}) => boolean}
 */
function _pluggyClassifier(accountsInBudget) {
  const configured = new Set(config.pluggy.accounts);
  const ids = new Set((accountsInBudget ?? []).map(account => account.id));
  const names = new Set((accountsInBudget ?? []).map(account => account.name));
  return failure => configured.has(failure.name) || names.has(failure.name)
    || (failure.id !== undefined && ids.has(failure.id));
}

/**
 * Registra por conta o resultado dos dois caminhos do bank sync. Conta que
 * nenhum caminho tentou não é conferida nem recebe `ok`: o estado anterior fica.
 * @param {object} ctx
 * @param {{attempted:Iterable<string>, failed:Array<{name:string, id?:string}>}} merged
 * @param {Array<{id:string, name:string, pluggyId?:string}>} accountsInBudget
 */
function _recordPluggyAccounts(ctx, merged, accountsInBudget) {
  const attempted = new Set(merged.attempted);
  const checked = new Set(ctx.bankSync.checkedAccountNames);
  ctx.bankSync.pluggyAccountNames = accountsInBudget.map(account => account.name);
  for (const account of accountsInBudget) {
    if (!attempted.has(account.name)) continue;
    const failed = merged.failed.some(item => item.name === account.name || item.id === account.id);
    ctx.bankSync.accounts[account.id] = { status: failed ? 'unavailable' : 'ok', completedAt: new Date().toISOString(), pluggyId: account.pluggyId };
    if (!failed) checked.add(account.name);
  }
  ctx.bankSync.checkedAccountNames = [...checked];
}

/**
 * Importa Pluggy e não-Pluggy no Actual; falha parcial marca o extrato no menu.
 * Cada falha de conta sai marcada pelo provedor da conta, não pela função que a
 * devolveu: Pluggy vai para a queda, as demais para o aviso imediato. As contas
 * tentadas e as falhas dos dois caminhos entram juntas na observação por conta;
 * se um caminho lança, o que o outro conferiu continua valendo.
 */
async function _importBankData(ctx) {
  let importFailed = 0;
  const accountsInBudget = _readPluggyAccounts();
  const isPluggy = _pluggyClassifier(accountsInBudget);
  const classified = failures => failures.map(f => ({ ...f, pluggy: isPluggy(f) }));
  const merged = { attempted: [], failed: [] };
  const collect = result => {
    importFailed += result.failed.length;
    ctx.abFailed.push(...classified(result.failed));
    ctx.newTransactions.push(...result.newTransactions);
    merged.attempted.push(...(result.attempted ?? []));
    merged.failed.push(...result.failed);
  };
  try {
    collect(await runPluggyBankSync());
  } catch (e) {
    importFailed += 1;
    warn('AB Pluggy sync error: ' + errMsg(e));
  }

  // Non-Pluggy accounts (SimpleFIN etc.)
  try {
    collect(await runNonPluggyBankSync());
  } catch (e) {
    importFailed += 1;
    warn('AB non-Pluggy sync error: ' + errMsg(e));
  }

  ctx.bankSync.importCompleted = importFailed === 0;
  if (accountsInBudget) _recordPluggyAccounts(ctx, merged, accountsInBudget);
  if (!DRY_RUN) {
    if (importFailed > 0) markPluggyConnectionFailure('falha ao importar o extrato no Actual');
    else markPluggySyncSuccess();
  }
}

async function doBankSync(ctx) {
  ctx.bankSync = { attempted: !SKIP_SYNC, accounts: {}, checkedAccountNames: [] };
  ctx.pluggyItems     = [];
  ctx.pluggyFailed    = [];
  ctx.abFailed        = [];
  ctx.newTransactions = [];

  // Retrato das lacunas ANTES de qualquer envio. As fases de e-mail carimbam
  // lastMorningBriefing/lastDailyEmail com hoje, e doErrorNotifications roda
  // depois delas — calcular lá encontraria os marcadores já atualizados e a
  // lacuna sempre zerada, deixando o aviso inerte.
  ctx.missedReports = computeMissedReports(loadState());

  const now = new Date();
  ctx.periodicEmailTickAt = now;
  if (!SKIP_SYNC && !DRY_RUN) initPeriodicEmails(now);
  const quiet = isBankQuietHours(now, config.limits.bankQuietStart, config.limits.bankQuietEnd);

  if (SKIP_SYNC) {
    log('\n🏦 Bank sync ignorado — modo force-email usa base existente');
  } else if (!FORCE && quiet) {
    log(`\n🏦 Bank sync ignorado — janela de silêncio noturno (${config.limits.bankQuietStart}h–${config.limits.bankQuietEnd}h)`);
  } else {
    log(`\n🏦 Actual Budget — ${config.actualBudget.accounts.length} contas`);

    // Check preventivo: SDK pinado vs sync-server (que auto-atualiza).
    // Mismatch é warning — o sync ainda funciona com o cache local antigo,
    // mas o próximo re-download do orçamento quebraria (PLAN.sdk-version-check.md).
    try {
      const compat = await checkServerCompat();
      if (!DRY_RUN && compat.ok) {
        saveState({ sdkCompat: {
          apiVersion: compat.apiVersion,
          serverVersion: compat.serverVersion ?? null,
          mismatch: compat.mismatch,
          checkedAt: new Date().toISOString(),
        } });
      }
      if (compat.mismatch) {
        const pair = `${compat.apiVersion}→${compat.serverVersion}`;
        warn(`⚠️  @actual-app/api ${compat.apiVersion} ≠ sync-server ${compat.serverVersion} — bank sync pode quebrar no próximo re-download do orçamento; bump do pacote necessário`);
        if (!DRY_RUN && !NO_NOTIFY && shouldSendVersionMismatchAlert(pair)) {
          await _sendLocalizedAlert('versionMismatch.title', 'versionMismatch.body', {
            api: compat.apiVersion, server: compat.serverVersion,
          });
          markVersionMismatchAlerted(pair);
        }
        if (!DRY_RUN && config.actualBudget.sdkAutoRepair && shouldAutoRepairSdk(pair)) {
          await _autoRepairSdk(ctx, compat, pair);
        }
      }
    } catch (e) { warn('version check error: ' + errMsg(e)); }

    // 1 download por sessão de bank sync (em vez de 1 por grupo de contas).
    // Garante cache local atualizado antes dos snapshots de transações.
    try {
      await _refreshBudget();
      ctx.budgetRefreshed = true;
    } catch (e) {
      // O ciclo do extrato abortou antes da importação: o menu não pode
      // continuar mostrando o último sucesso como se nada tivesse falhado.
      if (!DRY_RUN) markPluggyConnectionFailure(errMsg(e));
      throw e;
    }

    await _importBankData(ctx);
    ctx.orcamentoSincronizado = true;

    registrarAutomacoesDaImportacao(_traceAutomacao(ctx), ctx.newTransactions,
      { versaoPipeline: PIPELINE_VERSION });

    if (ctx.newTransactions.length > 0) {
      log(`\n🆕 ${ctx.newTransactions.length} transação(ões) nova(s) importada(s):`);
      for (const t of ctx.newTransactions)
        log(`  • ${t.account} | ${t.date} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${t.notes || '—'}`);
    } else {
      log('\n📭 Nenhuma transação nova importada neste sync');
    }
    if (!DRY_RUN) saveState({ lastActualSync: new Date().toISOString() });
  }
}

async function doSelfTransferLink(ctx) {
  ctx.selfTransfersLinked = null;
  if (config.actualBudget.selfTransferLink !== 'apply') return;

  // O gate era `ctx.newTransactions.length === 0 → return`, e isso deixava
  // órfã PARA SEMPRE qualquer transação que entrasse no orçamento por fora do
  // nosso bank sync: o app do Actual sincronizando sozinho, uma importação
  // manual, ou a transação já estar no banco quando `_runBankSync` tirou o
  // snapshot "antes" (ela nasce dentro de `beforeIds` e nunca conta como nova).
  // Sem backfill, nenhum tick futuro reavaliava — o par ficava dentro da janela
  // de 10 dias que `_fetchCandidates` varre, e ninguém olhava.
  // Cenário de regressão: um Pix de poucos reais, vinculado à mão pelo usuário
  // depois de cinco ticks seguidos reportarem "nenhuma transação nova".
  //
  // Agora quem decide é o estado do banco, não o que este tick por acaso
  // trouxe. `hasUnlinkedSelfTransfers` é UMA query SQL — barata o bastante para
  // rodar todo tick, e só acorda o caminho do SDK (uma leitura por conta)
  // quando há de fato o que vincular.
  if (ctx.newTransactions.length === 0 && !hasUnlinkedSelfTransfers()) return;

  try {
    const res = await linkSelfTransfers({ dryRun: DRY_RUN });
    ctx.selfTransfersLinked = res;
    if (res.linked.length > 0) {
      log(`\n🔗 ${res.linked.length} autotransferência(s) ${res.dryRun ? '(dry-run, não gravado) ' : ''}vinculada(s):`);
      for (const l of res.linked)
        log(`  • ${l.account} → ${l.transferAccount} | ${l.date} | ${formatAmount(l.amount)}`);
    }
    if (res.replaced.length > 0) {
      log(`\n🔁 ${res.replaced.length} crédito(s) PENDING ${res.dryRun ? '(dry-run, não gravado) ' : ''}apagado(s) na troca de vínculo para o POSTED:`);
      for (const r of res.replaced)
        log(`  • PENDING ${r.pendingId} → POSTED ${r.postedId} | débito ${r.debitId}`);
    }
    if (res.duplicates.length > 0) {
      log(`\n📋 ${res.duplicates.length} crédito(s) duplicado(s) de pagamento de fatura (apague à mão):`);
      for (const d of res.duplicates)
        log(`  • ${d.account} | ${d.date} | ${formatAmount(d.amount)}`);
    }
    // Autotransferência confirmada pela Pluggy cuja contraparte não existe no
    // orçamento — dinheiro que saiu do perímetro (Wise, conta não cadastrada).
    // Só loga: não é erro, não vira alerta e não cria transação. Até aqui esse
    // caso se misturava com "a contraparte ainda não importou" num `skipped`
    // que ninguém lia, e 66 das 71 órfãs de jan–jul/2026 eram dele.
    if (res.outOfPerimeter.length > 0) {
      log(`\n↗️  ${res.outOfPerimeter.length} autotransferência(s) sem contraparte no orçamento:`);
      for (const o of res.outOfPerimeter)
        log(`  • ${o.account} | ${o.date} | ${formatAmount(o.amount)} | destino ISPB ${o.ispb}${o.counterpartyName ? ` (${o.counterpartyName})` : ''}`);
    }
    if (res.errors.length > 0) {
      for (const e of res.errors) warn(`  ⚠️  ${e.msg}`);
      if (!DRY_RUN && !NO_NOTIFY) {
        await _sendLocalizedAlert('selfTransfer.title', 'selfTransfer.body', {
          lines: res.errors.map(e => e.msg).join('\n'),
        });
      }
    }
  } catch (e) { warn(`⚠️  Vínculo de autotransferências falhou: ${errMsg(e)}`); ctx.warnings.push({ phase: 'selfTransferLink', msg: errMsg(e) }); }
}

// Web Push das transações novas importadas — o aviso de "o que entrou desde a
// última vez", que abre o PWA autenticado.
//
// Roda DEPOIS de selfTransferLink de propósito: `ctx.newTransactions` foi
// capturado no bank sync e ainda lista a duplicata que aquela fase apaga ao
// converter uma autotransferência em transferência nativa. Notificar antes
// mostraria o mesmo Pix duas vezes.
async function doWebPushNewTxns(ctx) {
  if (DRY_RUN || NO_NOTIFY || ANY_EMAIL_FLAG) return;
  if (ctx.newTransactions.length === 0) return;
  if (!webPushConfigured()) return;

  try {
    const alive = filterExistingTransactionIds(ctx.newTransactions.map(t => t.id));
    const txns  = ctx.newTransactions.filter(t => alive.has(t.id));
    if (txns.length === 0) {
      log('📭 Transações novas já não existem no banco (autotransferência vinculada) — push não enviado');
      return;
    }

    const context = createLocaleContext(config.localization.locale);
    const notification = buildNewTxnsNotification(txns, { detail: config.webpush.detail, context });
    const result = await broadcastWebPush(notification, {
      more: count => context.t('notifications:newTxns.more', { count }),
    });
    if (result.sent > 0) {
      _recordPushEvent(notificationEvents.newTransactionsEvent({
        context, date: todayStr(), ids: txns.map(t => t.id),
      }));
      log(`📲 Web Push enviado para ${result.sent} aparelho(s)`);
    } else if (result.failed === 0 && result.pruned === 0) log('📭 Nenhum aparelho inscrito no Web Push');
  } catch (e) {
    // Push é acessório: nunca pode custar o tick.
    warn(`⚠️  Web Push falhou: ${errMsg(e)}`);
    ctx.warnings.push({ phase: 'webPushNewTxns', msg: errMsg(e) });
  }
}

// ─── BANK SYNC LEVE ──────────────────────────────────────────────────────────
// O tick leve existe para uma coisa só: puxar transação nova do Actual (que por
// baixo pede à API da Pluggy) e mandar o Web Push perto do fato, em vez de
// esperar a próxima das 4 janelas — entre 7h e 13h uma compra das 8h só virava
// notificação cinco horas depois.
//
// O que ele NÃO faz é a parte que importa: nada de navegador/coleta forçada,
// e-mail, LLM ou extração Open Finance. E, sobretudo, nenhuma escrita em estado
// agendado — nem fingerprint, nem markDayRun, nem gate de e-mail. Se ele
// carimbasse o fingerprint, a janela cheia seguinte veria "nada mudou".
//
// `computeMissedReports` também fica de fora de propósito: aquele retrato é
// tirado ANTES dos envios do dia e serve ao aviso de lacuna; refazê-lo fora de
// uma janela de envio zeraria o aviso.
async function doLightBankSync(ctx) {
  ctx.abFailed        = [];
  ctx.newTransactions = [];

  if (SKIP_SYNC) { log('\n🏦 Bank sync leve ignorado — modo force-email'); return; }
  if (isBankQuietHours(new Date(), config.limits.bankQuietStart, config.limits.bankQuietEnd)) {
    // 8–18 não cruza o silêncio noturno no default, mas as duas faixas são
    // configuráveis e quem as sobrepuser espera silêncio.
    log('\n🏦 Bank sync leve ignorado — janela de silêncio noturno');
    return;
  }

  log(`\n🏦 Bank sync leve — ${config.actualBudget.accounts.length} contas (sem e-mail, sem LLM)`);
  await _refreshBudget();
  const { failed, newTransactions } = await runBankSync();
  ctx.orcamentoSincronizado = true;
  ctx.abFailed        = failed;
  ctx.newTransactions = newTransactions;
  registrarAutomacoesDaImportacao(_traceAutomacao(ctx), newTransactions,
    { versaoPipeline: PIPELINE_VERSION, motivoIaPulado: 'tick_leve_sem_categorizacao' });

  if (newTransactions.length > 0) {
    log(`🆕 ${newTransactions.length} transação(ões) nova(s):`);
    for (const t of newTransactions)
      log(`  • ${t.account} | ${t.date} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${t.notes || '—'}`);
  } else {
    log('📭 Nenhuma transação nova');
  }
}

// Saída estruturada do tick leve. Curta de propósito: o tick não computa
// saldos, agendamentos nem contas em cheque especial, e imprimir campos vazios
// faria o log parecer um tick completo que não achou nada.
//
// Falha de bank sync aqui NÃO dispara alerta: `doErrorNotifications` compara
// fingerprints (que o tick leve não computa) e alertar sem essa comparação
// mandaria o mesmo aviso a cada hora. A janela cheia seguinte alerta.
function doLightStructuredOutput(ctx) {
  const total = config.actualBudget.accounts.length;
  const failedPct = total > 0 ? ctx.abFailed.length / total : 0;
  out(failedPct >= 0.5 ? 'STATUS:DEGRADED' : 'STATUS:OK');
  if (ctx.abFailed.length) out('AB_FAIL:' + ctx.abFailed.map(f => f.name).join(', '));
  if (ctx.warnings.length > 0) {
    const phases = [...new Set(ctx.warnings.map(w => w.phase))].join(',');
    out(`WARN:${ctx.warnings.length}:phases=${phases}`);
  }
}

// Confere se AB_ACCOUNTS ainda descreve o orçamento. Renomear uma conta no app
// do Actual não toca no .env, e a falha resultante é MUDA: as buscas por nome
// devolvem undefined e o fluxo da conta sai zerado, com o número errado na tela
// como se fosse real. Ver actual/accounts-check.js para o caso.
async function doAccountConfigCheck(ctx) {
  const check = checkAccountConfig();
  ctx.accountConfig = check;
  if (!check.available || check.ok) {
    // Voltou a bater: limpa a marca, para a mesma divergência voltar a alertar
    // se reaparecer.
    if (check.available && !DRY_RUN) markAccountConfigAlerted(null);
    return;
  }

  const linhas = describeAccountConfig(check);
  warn('⚠️  Configuração de contas divergente do orçamento:');
  for (const linha of linhas) warn(`  • ${linha}`);

  if (DRY_RUN || NO_NOTIFY || !shouldSendAccountConfigAlert(check.fingerprint)) return;
  await _sendLocalizedAlert('accountConfig.title', 'accountConfig.body', { lines: linhas.join('\n\n') });
  markAccountConfigAlerted(check.fingerprint);
}

// Coleta a saúde de consentimento (status do item + consentimentos concedidos)
// por item da Pluggy — o catálogo canônico é `resolvePluggyItems()`, nunca uma
// lista congelada (mesma lição de accounts.js: casar por ID vivo). Escreve estado (`consent-health.json`), por
// isso não entra em LIGHT_PHASES — mesma razão do balanceCheck.
/** Falha ao ler o espelho não derruba a saúde da conexão: vale a data guardada.
 * @param {{id:string, institutionName?:string|null}} item */
async function _itemAuthorization(item, read = fetchItemAuthorization) {
  try { return await read(item.id); }
  catch (e) {
    warn(`⚠️  Autorização da aplicação: "${item.institutionName || item.id}" não conferida (${errMsg(e)})`);
    return null;
  }
}

/** Item original do grupo (não o espelho MeuPluggy): só ele traz `statusDetail` e os
 * consentimentos da conexão. Sem original (grupo só de espelhos), vale o principal.
 * @param {{principal:any, membros:any[]}} grupo @param {Record<string, PluggyConexao>} conexoes */
function _itemOriginal({ principal, membros }, conexoes) {
  if (!ehEspelho(conexoes[principal.id])) return principal;
  return membros.find(m => !ehEspelho(conexoes[m.id])) ?? principal;
}

/** Autorização mais recente da conexão: lida no item original ou no próprio espelho MeuPluggy.
 * @param {{principal:any, membros:any[]}} grupo @param {Record<string, PluggyConexao>} conexoes */
async function _groupAuthorization(grupo, conexoes) {
  const { membros } = grupo;
  const lidas = await Promise.all([
    _itemAuthorization(_itemOriginal(grupo, conexoes)),
    ...membros.filter(m => ehEspelho(conexoes[m.id]))
      .map(m => _itemAuthorization(m, fetchOwnAuthorization)),
  ]);
  const fim = (/** @type {any} */ a) => Date.parse(a.expiresAt ?? '') || 0;
  return lidas.filter(a => a !== null).sort((a, b) => fim(b) - fim(a)
    || Number(b.expired) - Number(a.expired))[0] ?? null;
}

/** Itens que as leituras complementares consultam: um por conexão. */
function _distinctPluggyItems(items = resolvePluggyItems()) {
  return itensDistintos(items, loadState().pluggyConexoes);
}

async function doConsentHealthCheck(ctx) {
  const cached = consentHealthStore.read();
  /** @param {any} doc @returns {Map<string, any>} */
  const asMap = doc => new Map(
    /** @type {[string, any][]} */ (Object.entries(doc.items || {})
      .map(([id, e]) => [id, /** @type {any} */ (e).status])
      .filter(([, s]) => s)));
  ctx.consentHealth = asMap(cached);
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;

  if (!resolvePluggyItems().length) return;
  if (!DRY_RUN) await atualizarContas();
  const conexoes = loadState().pluggyConexoes ?? {};
  const grupos = agruparItens(resolvePluggyItems(), conexoes);
  const items = grupos.map(g => g.principal);
  const liveIds = new Set(items.map(item => item.id));
  const onlyLive = () => new Map([...asMap(consentHealthStore.read())].filter(([id]) => liveIds.has(id)));

  const now = new Date();
  /** @type {Map<string, ConsentStatus>} */
  const successes = new Map();
  /** @type {Map<string, string>} */
  const failures = new Map();
  for (const grupo of grupos) {
    const item = grupo.principal;
    const original = _itemOriginal(grupo, conexoes);
    try {
      const [itemStatus, consents, authorization] = await Promise.all([
        fetchItemStatus(original.id), fetchItemConsents(original.id), _groupAuthorization(grupo, conexoes),
      ]);
      successes.set(item.id, normalizeConsentStatus({
        itemId: item.id, institutionName: item.institutionName || item.id,
        itemStatus, consents, now,
        authorization: carryAuthorization(authorization, ctx.consentHealth.get(item.id)),
      }));
    } catch (e) {
      failures.set(item.id, 'unavailable');
      warn(`⚠️  Saúde de consentimento: "${item.institutionName || item.id}" indisponível (${errMsg(e)})`);
    }
  }

  if (!DRY_RUN) {
    try { consentHealthStore.recordBatch({ attemptedAt: now.toISOString(), successes, failures }); }
    catch { warn('⚠️  Não foi possível persistir saúde de consentimentos; usando valores em memória neste tick'); }
    try { consentHealthStore.pruneTo(liveIds); }
    catch { warn('⚠️  Não foi possível podar consentimentos de conexões fora do catálogo'); }
  }
  ctx.consentHealth = onlyLive();
}

/** Nome do texto de cada situação do secret em `notifications:errors.pluggySecret`. */
const PLUGGY_SECRET_TEXT = Object.freeze({
  expiring: 'expiring', expired: 'expired',
  'pluggy-secret-expired': 'secretExpired', 'pluggy-keys-unauthorized': 'keysUnauthorized',
  'pluggy-client-disabled': 'clientDisabled',
});

/**
 * Guarda o que a /auth mostrou neste processo: falha tipada fica gravada até uma
 * autenticação bem-sucedida; erro genérico (rede, 5xx) não altera o estado.
 * @returns {string|null} falha vigente
 */
function _recordPluggySecretFailure() {
  const observed = require('../pluggy/api.js').estadoDaAutenticacao().falha;
  const stored = loadState().pluggySecretFalha ?? null;
  if (observed === undefined) return stored;
  if (observed !== stored) saveState({ pluggySecretFalha: observed });
  return observed;
}

/**
 * Aviso do secret da Pluggy: recusa da /auth ou vencimento (ver pluggy/secret.js).
 * Uma vez por ocorrência; a véspera lembra uma vez por dia. A marca só é gravada
 * com entrega confirmada e some quando o secret volta a valer (rearma).
 * @param {string} ts
 */
async function _notifyPluggySecret(ts) {
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;
  const { statusDoSecret } = require('../pluggy/secret.js');
  const now = new Date();
  const status = statusDoSecret({
    criadoEm: config.pluggy.clientSecretCriadoEm, agora: now, falha: _recordPluggySecretFailure(),
  });
  const marked = loadState().pluggySecretAlertado ?? null;
  if (status.state === 'ok') {
    if (marked) saveState({ pluggySecretAlertado: null });
    return;
  }
  const key = status.state === 'expiring' ? `expiring:${dates.isoDate(now)}` : status.state;
  if (marked?.key === key) return;
  const text = PLUGGY_SECRET_TEXT[status.state];
  const values = {
    count: status.daysLeft, date: _alertContext().fmt.fmtDateFull(status.expiresOn),
    presumed: status.presumido ? _alertText('pluggySecret.presumed') : '', ts,
  };
  const variant = status.state === 'expiring' && status.daysLeft === 0 ? 'expiringToday' : text;
  const delivered = await _sendLocalizedAlert(`pluggySecret.${variant}.title`, `pluggySecret.${variant}.body`, values);
  if (delivered) saveState({ pluggySecretAlertado: { key, at: now.toISOString() } });
}

/** Estados de consentimento/autorização que pedem ação no app do banco ou no Passport. */
const CONSENT_AUTH_ALERT_STATES = new Set([
  'login-error', 'outdated', 'waiting-user-input', 'revoked', 'consent-expired', 'consent-expiring',
  'authorization-expired', 'error', 'no-consent',
]);

/**
 * Aviso real de autorização/consentimento pela leitura da API oficial. Uma vez
 * por episódio e por conexão: a marca só é gravada depois que ao menos um canal
 * confirma a entrega, então falha de envio repete no próximo ciclo. Item em
 * atualização (transitório) mantém a marca. Conexão
 * observada saudável limpa a marca (rearma); conexão sem observação no ciclo
 * mantém a marca; conexão fora do catálogo vivo é ignorada e perde a marca. Substitui o antigo aviso do pedido de atualização via
 * navegador sem herdar seu estado.
 * @param {any} ctx @param {string} ts
 */
async function _notifyConsentAuth(ctx, ts) {
  if (DRY_RUN || NO_NOTIFY) return;
  const current = ctx.consentHealth instanceof Map ? ctx.consentHealth : new Map();
  const previous = loadState().consentAuthAlerted;
  const alerted = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
  /** @type {Record<string, string>} */
  const kept = { ...alerted };
  /** @type {Record<string, string>} */
  const pending = {};
  /** @type {string[]} */
  const names = [];
  const liveIds = new Set(_distinctPluggyItems().map(item => item.id));
  const hasCatalog = liveIds.size > 0;
  if (hasCatalog) for (const id of Object.keys(kept)) if (!liveIds.has(id)) delete kept[id];
  for (const [id, status] of current) {
    if (!status || (hasCatalog && !liveIds.has(id))) continue;
    if (status.state === 'updating') continue;
    if (!CONSENT_AUTH_ALERT_STATES.has(status.state)) {
      delete kept[id];
    } else if (!alerted[id]) {
      pending[id] = String(status.state);
      names.push(status.institutionName || id);
    }
  }
  if (JSON.stringify(alerted) !== JSON.stringify(kept)) saveState({ consentAuthAlerted: kept });
  if (names.length === 0) return;
  const delivered = await _sendLocalizedAlert('pluggyAuth.title', 'pluggyAuth.body', { names: names.join(', '), ts });
  if (delivered) saveState({ consentAuthAlerted: { ...kept, ...pending } });
}

/**
 * Lista vazia que não prova nada (`isSuspectEmpty`): o chamador registra falha e o
 * último dado válido fica.
 * @param {{product:'bills'|'investments'|'loans', raw:any[], previous:any[]|undefined,
 *   label:string, status?:ConsentStatus|null}} input
 */
function _keepsPrevious({ product, raw, previous, label, status }) {
  const suspect = isSuspectEmpty({ product, rawCount: raw.length, previousCount: previous?.length ?? 0, status });
  if (suspect) warn(`⚠️  "${label}": ${product} voltou vazio na Pluggy; último dado mantido`);
  return suspect;
}

// Coleta faturas fechadas de cartão via `/bills?accountId=`. A chave do store
// é sempre o ID Actual da conta (Global Constraints do plano P1), mas a API da
// Pluggy espera o UUID Pluggy da conta no parâmetro `accountId` — mesma
// convenção que `/accounts/{id}` (P0) e `/transactions?accountId=`
// (pluggy/extract.js `_fetchAllTransactions`); `listPluggyAccounts()` é quem já
// resolve essa ponte, sem cache (mesma razão de balanceCheck: cache de
// identidade de conta erra depois de uma renomeação). Escreve estado, por isso
// fica fora de LIGHT_PHASES.
async function doBillsCheck(ctx) {
  const cached = billsStore.read();
  const asMap = doc => new Map(Object.entries(doc.accounts || {}).map(([id, e]) => [id, e.bills || []]));
  const cartoes = (config.actualBudget.contas || []).filter(c => c.papel === 'cartao' && c.pluggy);
  // Rotativo sai do que está guardado mesmo quando a coleta não roda: a fatura
  // vencida não deixa de existir porque a Pluggy está fora.
  const setBills = doc => {
    ctx.bills = asMap(doc);
    ctx.revolvingCards = revolvingCards(ctx.bills, cartoes);
    // O rotativo sai do documento guardado mesmo sem a coleta online: a fonte
    // que o push usa foi conferida. A fatura estimada só entra se o cálculo
    // concluir — falha não pode parecer "não há fatura".
    _markAlertSource(ctx, 'revolving');
    try {
      ctx.closedBillCards = closedBillCards(ctx.bills, cartoes, fetchClosedBillTotals);
      _markAlertSource(ctx, 'closed-bill');
    }
    catch (e) {
      warn(`⚠️  Fatura fechada estimada indisponível: ${errMsg(e)}`);
      ctx.closedBillCards = [];
    }
  };
  setBills(cached);
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;
  if (!cartoes.length) return;

  let pluggyAccounts;
  try { pluggyAccounts = listPluggyAccounts(); }
  catch (e) {
    warn(`⚠️  Fatura: orçamento ilegível (${errMsg(e)})`);
    return;
  }
  const pluggyIdByActualId = new Map(pluggyAccounts.map(a => [a.id, a.pluggyId]));

  const now = new Date();
  /** @type {Map<string, Bill[]>} */
  const successes = new Map();
  /** @type {Map<string, string>} */
  const failures = new Map();
  for (const conta of cartoes) {
    const pluggyId = pluggyIdByActualId.get(conta.id);
    if (!pluggyId) continue; // não sincronizada pela Pluggy no orçamento — nada a buscar
    try {
      const raw = await fetchAccountBills(pluggyId);
      if (_keepsPrevious({ product: 'bills', raw, previous: cached.accounts[conta.id]?.bills, label: conta.rotulo })) {
        failures.set(conta.id, 'unavailable');
        continue;
      }
      successes.set(conta.id, raw.map(normalizeBill));
    } catch (e) {
      failures.set(conta.id, 'unavailable');
      warn(`⚠️  Fatura: "${conta.rotulo}" indisponível (${errMsg(e)})`);
    }
  }

  if (!DRY_RUN) {
    try { billsStore.recordBatch({ attemptedAt: now.toISOString(), successes, failures }); }
    catch { warn('⚠️  Não foi possível persistir faturas; usando valores em memória neste tick'); }
  }
  setBills(billsStore.read());
}

// Relê, direto da Pluggy e por id, as parcelas já importadas: o
// `raw_synced_data` perde a data da compra e congela fatura e status na
// primeira importação (ver `installmentDetailsOf`). Um pedido por lote de 100
// ids por cartão. Falha mantém o cache anterior. Escreve estado, por isso fica
// fora de LIGHT_PHASES.
async function doInstallmentsCheck() {
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;
  let sources;
  try { sources = fetchInstallmentSources(); }
  catch (e) {
    warn(`⚠️  Parcelas: orçamento ilegível (${errMsg(e)})`);
    return;
  }
  if (!sources.length) return;

  /** @type {Map<string, Record<string, InstallmentDetails>>} */
  const successes = new Map();
  /** @type {Map<string, string>} */
  const failures = new Map();
  for (const source of sources) {
    try { successes.set(source.accountId, await fetchInstallmentDetails(source.pluggyAccountId, source.ids)); }
    catch (e) {
      failures.set(source.accountId, 'unavailable');
      warn(`⚠️  Parcelas: "${source.name}" indisponível (${errMsg(e)})`);
    }
  }

  if (DRY_RUN) return;
  try { installmentsStore.recordBatch({ attemptedAt: new Date().toISOString(), successes, failures }); }
  catch { warn('⚠️  Não foi possível persistir parcelas; o payload importado segue valendo'); }
}

/** IDs de contratos devolvidos já quitados (saldo zero ou ausente), que
 * `filterActiveLoans` descarta antes de persistir.
 * @param {Loan[]} normalized @returns {Set<string>} */
function _settledLoanIds(normalized) {
  return new Set(normalized
    .filter(l => l.id && (l.outstandingBalance === null || l.outstandingBalance <= 0))
    .map(l => l.id));
}

/** Dívida gravada num item duplicado sai quando o principal da conexão a devolveu —
 * ativa ou quitada (saldo zero); contratos que o principal não devolveu permanecem no membro.
 * @param {Map<string, Loan[]>} successes @param {any} cached
 * @param {Map<string, Set<string>>} [settled] */
function _dropDuplicateLoans(successes, cached, settled = new Map()) {
  for (const { principal, membros } of agruparItens(resolvePluggyItems(), loadState().pluggyConexoes)) {
    if (!successes.has(principal.id)) continue;
    const devolvidos = new Set([
      ...(successes.get(principal.id) ?? []).map(l => l.id),
      ...(settled.get(principal.id) ?? []),
    ]);
    if (!devolvidos.size) continue;
    for (const { id } of membros) {
      const loans = cached.items[id]?.loans;
      if (id === principal.id || !loans?.length) continue;
      successes.set(id, loans.filter(l => !devolvidos.has(l.id)));
    }
  }
}

// Coleta contratos de crédito ATIVOS via `/loans?itemId=`. Por item, não por
// conta configurada — uma dívida pode existir sem nenhuma entrada em
// contas[] ainda, e a Central de dívidas precisa enxergá-la para o usuário
// poder linkar. `filterActiveLoans` já exclui cheque especial (P0 trata) e
// contrato quitado ANTES de persistir — nenhum dado de contrato quitado toca
// o disco. Escreve estado, por isso fica fora de LIGHT_PHASES.
async function doLoansCheck(ctx) {
  const cached = loansStore.read();
  const asMap = doc => new Map(Object.entries(doc.items || {}).map(([id, e]) => [id, e.loans || []]));
  ctx.loans = asMap(cached);
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;

  const items = _distinctPluggyItems();
  if (!items.length) return;

  const now = new Date();
  /** @type {Map<string, Loan[]>} */
  const successes = new Map();
  /** @type {Map<string, Set<string>>} */
  const settled = new Map();
  /** @type {Map<string, string>} */
  const failures = new Map();
  for (const item of items) {
    try {
      const raw = await fetchItemLoans(item.id);
      if (_keepsPrevious({ product: 'loans', raw, previous: cached.items[item.id]?.loans,
        label: item.institutionName || item.id, status: ctx.consentHealth?.get(item.id) })) {
        failures.set(item.id, 'unavailable');
        continue;
      }
      const institutionName = item.institutionName || item.id;
      const normalized = raw.map(r => normalizeLoan({ raw: r, itemId: item.id, institutionName }));
      settled.set(item.id, _settledLoanIds(normalized));
      successes.set(item.id, filterActiveLoans(normalized));
    } catch (e) {
      failures.set(item.id, 'unavailable');
      warn(`⚠️  Dívida: "${item.institutionName || item.id}" indisponível (${errMsg(e)})`);
    }
  }

  _dropDuplicateLoans(successes, cached, settled);

  if (!DRY_RUN) {
    try { loansStore.recordBatch({ attemptedAt: now.toISOString(), successes, failures }); }
    catch { warn('⚠️  Não foi possível persistir dívidas; usando valores em memória neste tick'); }
  }
  ctx.loans = asMap(loansStore.read());
}

// Correção automática de empréstimo sem extrato nem Pluggy: lança juros + índice na data-base
// de cada contrato (`actual/correcao-divida-tick.js`). Escreve no orçamento, então respeita o
// DRY_RUN e fica fora de LIGHT_PHASES. Roda antes do snapshot de contas: o saldo do tick já
// inclui a correção. Um push por correção lançada.
async function doDebtCorrections(ctx, runTick = require('../actual/correcao-divida-tick.js').runCorrectionsTick) {
  ctx.debtCorrections = [];
  try {
    // Saldo do razão precisa estar atualizado mesmo com o bank sync pulado (janela de silêncio);
    // sem refresh duplicado quando o bank sync acabou de recarregar neste tick.
    const refresh = ctx.budgetRefreshed ? undefined : _refreshBudget;
    const res = await runTick({ dryRun: DRY_RUN, refresh });
    ctx.debtCorrections = res.posted;
    for (const w of res.warnings) warn(`⚠️  Correção de dívida: ${w}`);
    for (const w of res.waiting) log(`⏳ Correção de dívida ${w.accountId} (${w.to}): aguardando o índice ${w.missing}`);
    for (const p of res.posted) {
      log(`💸 Correção ${DRY_RUN ? '(dry-run, não gravada) ' : ''}${p.name}: ${formatAmount(p.amount)} em ${p.to}`);
    }
    if (DRY_RUN) return;
    for (const p of res.posted) await _notifyDebtCorrection(ctx, p);
    for (const w of res.warnings) ctx.warnings.push({ phase: 'debtCorrections', msg: w });
  } catch (e) {
    warn(`⚠️  Correção de dívidas falhou: ${errMsg(e)}`);
    ctx.warnings.push({ phase: 'debtCorrections', msg: errMsg(e) });
  }
}

// Separa juros e principal nos pagamentos de empréstimo com a opção ligada
// (`actual/parcela-divida.js`). Depois de debtCorrections: os juros do período já estão no razão.
async function doDebtPaymentSplits(ctx, runTick = require('../actual/parcela-divida.js').runPaymentSplitsTick) {
  try {
    const res = await runTick({ dryRun: DRY_RUN });
    for (const w of res.warnings) warn(`⚠️  Juros e principal: ${w}`);
    for (const w of res.waiting) log(`⏳ Juros e principal ${w.accountId} (${w.date}): aguardando a correção do período`);
    for (const s of res.splits) {
      log(`✂️  Pagamento ${DRY_RUN ? '(dry-run, não gravado) ' : ''}${s.name} em ${s.date}: `
        + `juros ${formatAmount(s.interest)}, principal ${formatAmount(s.principal)}`);
    }
    if (!DRY_RUN) for (const w of res.warnings) ctx.warnings.push({ phase: 'debtPaymentSplits', msg: w });
  } catch (e) {
    warn(`⚠️  Separação de juros e principal falhou: ${errMsg(e)}`);
    ctx.warnings.push({ phase: 'debtPaymentSplits', msg: errMsg(e) });
  }
}

async function _notifyDebtCorrection(ctx, posting) {
  if (NO_NOTIFY || ANY_EMAIL_FLAG || !webPushConfigured()) return;
  try {
    const context = createLocaleContext(config.localization.locale);
    const notification = buildDebtCorrectionNotification({
      accountId: posting.accountId, account: posting.name, amount: posting.amount, date: posting.to,
      detail: config.webpush.detail, context,
    });
    const result = await broadcastWebPush(notification);
    if (result.sent > 0) {
      _recordPushEvent(notificationEvents.debtCorrectionEvent({
        context, accountId: posting.accountId, account: posting.name, date: posting.to,
      }));
    }
  } catch (e) {
    warn(`⚠️  Web Push da correção falhou: ${errMsg(e)}`);
    ctx.warnings.push({ phase: 'debtCorrections', msg: errMsg(e) });
  }
}

// Reconcilia posições de investimento/reserva contra o razão. Só busca
// itens efetivamente referenciados por contas[].investimentoItemIds — ao
// contrário de Loans/Bills/Consents, investimento sem vínculo não tem
// consumidor algum. Escreve estado (store + gate de alerta), por isso fica
// fora de LIGHT_PHASES.
function _setInvestmentsView(ctx, view) {
  ctx.investmentsView = view;
  if (view.some(v => v.state === 'ledger-unavailable')) {
    warn('⚠️  Verificação de investimentos: orçamento ilegível');
  }
}

async function doInvestmentsCheck(ctx) {
  const contas = config.actualBudget.contas || [];
  const linkedItemIds = [...new Set(contas.flatMap(c => c.investimentoItemIds || []))];

  const cached = investmentsStore.read();
  const buildView = () => buildInvestmentsViewLive(
    contas, investmentsStore.read(), dates.abDateInt(),
    itensParaVinculo(resolvePluggyItems(), loadState().pluggyConexoes, linkedItemIds),
  );

  if (!config.pluggy.clientId || !config.pluggy.clientSecret || !linkedItemIds.length) {
    _setInvestmentsView(ctx, buildView());
    return;
  }

  const now = new Date();
  /** @type {Map<string, InvestmentPosition[]>} */
  const successes = new Map();
  /** @type {Map<string, string>} */
  const failures = new Map();
  for (const itemId of linkedItemIds) {
    try {
      const raw = await fetchItemInvestments(itemId);
      if (_keepsPrevious({ product: 'investments', raw, previous: cached.items[itemId]?.positions, label: itemId })) {
        failures.set(itemId, 'unavailable');
        continue;
      }
      successes.set(itemId, raw.map(r => normalizeInvestment({ raw: r, itemId })));
    } catch (e) {
      failures.set(itemId, 'unavailable');
      warn(`⚠️  Investimentos: item "${itemId}" indisponível (${errMsg(e)})`);
    }
  }

  if (!DRY_RUN) {
    try { investmentsStore.recordBatch({ attemptedAt: now.toISOString(), successes, failures }); }
    catch { warn('⚠️  Não foi possível persistir investimentos; usando valores em memória neste tick'); }
  }

  _setInvestmentsView(ctx, buildView());

  const divergentes = ctx.investmentsView.filter(v => v.state === 'divergent');
  if (!divergentes.length) {
    // Voltou a bater: limpa as duas marcas, para a mesma divergência voltar a
    // alertar se reaparecer.
    if (!DRY_RUN) { markInvestmentDriftSeen(null); markInvestmentDriftAlerted(null); }
    return;
  }
  for (const v of divergentes) {
    warn(`⚠️  Investimentos "${v.rotulo}": subtotal Pluggy diverge do razão em ${formatAmount(v.diffCents)}`);
  }
  if (DRY_RUN || NO_NOTIFY) return;

  // Um fingerprint por conta divergente, ordenado — mesma disciplina de
  // balanceCheck: ler o gate ANTES de gravar a observação nova.
  const combinado = divergentes.map(v => v.driftFingerprint).sort().join('|');
  const alertar = shouldSendInvestmentDriftAlert(combinado);
  markInvestmentDriftSeen(combinado);
  if (!alertar) return;

  await _sendLocalizedAlert('investmentDrift.title', 'investmentDrift.body', {
    lines: divergentes.map(v => `${v.rotulo}: Pluggy ${formatAmount(v.summary.subtotal)} × razão ${formatAmount(v.ledgerCents)}`).join('\n'),
  });
  markInvestmentDriftAlerted(combinado);
}

// Feriados oficiais da ANBIMA (`lib/feriados.js`), que `dates.isBusinessDay`
// lê. Primeira fase do tick completo, para as seguintes (gates do dia 1 do mês,
// prazo útil da fatura, guarda de saldo) já verem o ano atualizado. Rebusca só
// ano ausente ou com mais de 30 dias; store próprio, fora de LIGHT_PHASES.
async function doFeriados() {
  if (DRY_RUN) return;
  const { fetched, failed, missing } = await refreshHolidays();
  if (fetched.length) log(`📅 Feriados ANBIMA atualizados: ${fetched.join(', ')}`);
  for (const f of failed) warn(`⚠️  Feriados ${f.year} da ANBIMA indisponíveis: ${f.error}`);
  if (missing.length) {
    warn(`⚠️  Sem lista oficial de feriados para ${missing.join(', ')}: dia útil usa só os feriados de data fixa`);
  }
}

// Lista oficial de bancos do BCB (COMPE): atualiza o cache local no máximo uma
// vez a cada 30 dias, antes do bankSync que resolve os nomes das instituições.
// Falha/invalidez mantém a última lista válida (ou a versionada) e avisa uma vez.
async function doBancosBcb() {
  if (DRY_RUN) return;
  const resultado = await refreshBancosBcb();
  if (resultado.status === 'updated') log('🏦 Lista de bancos do BCB atualizada');
}

// Projeção emitida do mês (`actual/projecao-emitida.js`): a primeira projeção válida
// de cada mês fica guardada para a comparação com o realizado. Mês já gravado
// não relê nada. Store próprio, fora de LIGHT_PHASES.
async function doForecastSnapshot() {
  if (DRY_RUN) return;
  const result = await recordEmittedForecast({
    actualBudget: config.actualBudget, appVersion: appVersion(),
  });
  if (result.status === 'recorded') log(`🗂️  Projeção de ${result.month} registrada`);
  if (result.reason) warn(`⚠️  Projeção de ${result.month} não registrada: ${result.reason}`);
}

// Fotografia do mês anterior (`actual/fechamento-mes.js`): uma vez por mês, a partir do
// dia 10, só depois de a coleta do ciclo concluir. Fica fora de LIGHT_PHASES.
async function doFechamentoMes(ctx) {
  if (DRY_RUN || !ctx.bankSync?.importCompleted) return;
  const result = require('../actual/fechamento-mes.js').capturarFechamentoDoApp();
  if (result.status === 'recorded') log(`📸 Fechamento de ${result.mes} fotografado`);
  if (result.status === 'failed') {
    warn(`⚠️  Fechamento de ${result.mes} não fotografado: ${result.motivo}`);
  }
}

// Histórico de revisões do orçamento (`actual/orcamento-historico.js`): compara o orçamento
// baixado neste ciclo com o último registrado. Sem download concluído não há o que observar.
// Falha de conta bancária não altera o orçamento e não impede a captura.
function doHistoricoOrcamento(ctx) {
  if (DRY_RUN || !ctx.orcamentoSincronizado) return;
  const result = require('../actual/orcamento-historico.js').capturarHistoricoDoApp();
  let aviso = null;
  if (result.status === 'failed') aviso = result.motivo;
  else if (result.ambiguos) aviso = `${result.ambiguos} par(es) com linhas divergentes`;
  if (!aviso) return;
  warn(`⚠️  Histórico do orçamento: ${aviso}`);
  ctx.warnings.push({ phase: 'historicoOrcamento', msg: aviso });
}

// Indicadores do BCB/IBGE: busca em toda janela completa (o PTAX fecha ~13h e a
// página mostra o valor do dia), com cooldown de 1h contra retry. Escreve num
// store PRÓPRIO — nunca no state.json de agendamento. Fica fora de LIGHT_PHASES.
// O cooldown não vale com série do catálogo fora do documento: é o deploy que
// acrescentou indicador logo depois de uma busca.
const INDICADORES_COOLDOWN_MS = 60 * 60 * 1000;
// Roda ANTES de monthlyReport: a série persistida e o e-mail do patrimônio usam
// a PTAX recém-obtida (via `ctx.indicadores`, que vale também em dry-run).
async function doIndicadores(ctx) {
  const previous = indicadoresStore.read();
  const recent = previous.lastAttemptAt
    && Date.now() - Date.parse(previous.lastAttemptAt) < INDICADORES_COOLDOWN_MS
    && coversCatalog(previous);
  if (recent) {
    // Cooldown NÃO zera `macroAlerts`: zerar faz `_sendAlertNotification`
    // persistir `macroAlerts: []`, apagando o fingerprint já entregue — e o
    // mesmo evento (que segue no documento) seria reenviado quando o cooldown
    // expirasse. Recalcula do documento anterior para manter o conjunto vivo.
    ctx.macroAlerts = buildMacroAlerts(previous);
    ctx.indicadores = previous;
    _markAlertSource(ctx, 'mercado');
    return;
  }

  const curr = await fetchIndicators(previous);
  ctx.macroAlerts = buildMacroAlerts(curr);
  ctx.indicadores = curr;
  _markAlertSource(ctx, 'mercado');
  if (!DRY_RUN) {
    try { indicadoresStore.write(curr); }
    catch { warn('⚠️  Não foi possível persistir indicadores; usando valores em memória'); }
  }
}

// Descobre CPF/CNPJ do titular via `/identity?itemId=`, por item — mesmo
// raciocínio do consentHealthCheck/loansCheck: identidade não é por conta
// configurada. Só document/documentType/taxNumber saem do payload bruto
// (actual/identity.js `extractCandidateDocuments`); o resto nunca chega
// aqui. Documento já confirmado (autotransferencia.documentos) nunca vira/
// permanece candidato — filtrado dentro de `identityStore.mergeBatch`.
// Escreve estado, por isso fica fora de LIGHT_PHASES.
async function doIdentityCheck(ctx) {
  ctx.identityCandidates = buildIdentityCandidatesView(identityStore.read());
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;

  const items = _distinctPluggyItems();
  if (!items.length) return;

  const now = new Date();
  /** @type {Map<string, {institutionName: string, candidates: Array<{digits:string,documentType:string}>}>} */
  const foundByItem = new Map();
  /** @type {Map<string, 'not-found'|'unavailable'|'invalid'>} */
  const failures = new Map();
  for (const item of items) {
    const institutionName = item.institutionName || item.id;
    try {
      const raw = await fetchItemIdentity(item.id);
      foundByItem.set(item.id, { institutionName, candidates: extractCandidateDocuments(raw) });
    } catch (e) {
      failures.set(item.id, 'unavailable');
      warn(`⚠️  Identidade: item "${institutionName}" indisponível (${errMsg(e)})`);
    }
  }

  if (!DRY_RUN) {
    try {
      identityStore.mergeBatch({
        attemptedAt: now.toISOString(), foundByItem, failures,
        confirmedDocuments: config.actualBudget.selfTransferDocuments || [],
      });
    } catch { warn('⚠️  Não foi possível persistir candidatos de identidade; usando cache anterior neste tick'); }
  }
  ctx.identityCandidates = buildIdentityCandidatesView(identityStore.read());
}

// Compara a soma do razão com o saldo que o banco reporta, conta a conta. É a
// guarda que teria pego no mesmo dia um PIX que o fuzzy match do SDK
// absorveu dentro de um filho de split — e pega qualquer variante
// dessa classe de bug, porque o saldo é o invariante. Ver actual/balance-check.js
// para o recorte (só contas BANK sincronizadas pela Pluggy) e o porquê.
//
// Roda DEPOIS de selfTransferLink de propósito: aquela fase apaga a duplicata do
// par de autotransferência, e comparar antes acusaria uma divergência que a
// própria pipeline estava prestes a resolver. Fica depois de webPushNewTxns pelo
// mesmo raciocínio de latência que ordena aquela fase: seis chamadas HTTP à
// Pluggy não podem entrar na frente da notificação.

/** Classifica a mensagem de erro numa falha global da Pluggy, para o log
 * distinguir credencial ausente de indisponibilidade de rede — "Pluggy
 * indisponível" sozinho não dizia qual das duas era, e as ações de correção
 * são diferentes. @param {unknown} e @returns {'auth'|'rede'|'desconhecida'} */
function _classifyPluggyError(e) {
  const msg = errMsg(e);
  if (/client_id|client_secret|auth/i.test(msg)) return 'auth';
  if (/timeout|econnrefused|enotfound|network/i.test(msg)) return 'rede';
  return 'desconhecida';
}

/**
 * Funde a coleta do tick no cache de perfis, grava (fora do dry-run) e devolve
 * os perfis resolvidos. Falha de gravação não derruba o tick: o valor em
 * memória vale até o próximo.
 */
function _applyProfileBatch(cached, batch, now) {
  const merged = mergeFinancialProfileBatch(cached, batch);
  if (!DRY_RUN) {
    try { financialProfileStore.recordBatch(batch); }
    catch {
      warn('⚠️  Não foi possível persistir perfis financeiros; usando valores em memória neste tick');
    }
  }
  return resolveFinancialProfiles({
    document: merged,
    configuredAccounts: config.actualBudget.contas,
    ledgerBalances: {},
    now,
  });
}

async function doBalanceCheck(ctx) {
  ctx.balanceDrift = {
    ok: true, available: false, compared: 0, drifts: [], deferred: [], unmatched: [],
    fingerprint: null,
  };
  const now = new Date();
  let contas;
  try { contas = listPluggyAccounts(); }
  catch (e) {
    warn(`⚠️  Verificação de saldo: orçamento ilegível (${errMsg(e)})`);
    contas = [];
  }

  const cached = financialProfileStore.read();
  ctx.financialProfiles = resolveFinancialProfiles({
    document: cached,
    configuredAccounts: config.actualBudget.contas,
    ledgerBalances: {},
    now,
  });
  if (!config.pluggy.clientId || !config.pluggy.clientSecret || !contas.length) return;

  let fetched;
  try {
    fetched = await fetchPluggyAccounts(contas.map(account => account.pluggyId));
  } catch (fetchError) {
    /** @type {Map<string, 'unavailable'>} */
    const failures = new Map(contas.map(account => [account.id, 'unavailable']));
    const batch = { attemptedAt: now.toISOString(), successes: new Map(), failures };
    ctx.financialProfiles = _applyProfileBatch(cached, batch, now);
    warn(`⚠️  Verificação de saldo: Pluggy indisponível (classe: ${_classifyPluggyError(fetchError)})`);
    return;
  }

  /** @type {Map<string, FinancialProfile>} */
  const successes = new Map();
  /** @type {Map<string, 'not-found'|'unavailable'|'invalid'>} */
  const failures = new Map();
  // Tipo da CONTA na Pluggy (`BANK`/`CREDIT`), por id do Actual. A reconciliação
  // diária precisa dele para saber se o valor vem com sinal invertido — e não
  // pode adivinhar: ver o aviso em `normalizeTransactionPayload`.
  ctx.pluggyAccountTypes = {};
  for (const account of contas) {
    const snapshot = fetched.accounts.get(account.pluggyId);
    if (!snapshot) {
      const failure = fetched.failures.get(account.pluggyId) || 'unavailable';
      failures.set(account.id, failure);
      warn(`⚠️  Perfil financeiro: "${account.name}" (${failure})`);
      continue;
    }
    if (snapshot.type) ctx.pluggyAccountTypes[account.id] = snapshot.type;
    try {
      successes.set(account.id, normalizeFinancialProfile(account, snapshot, now));
    } catch {
      failures.set(account.id, 'invalid');
      warn(`⚠️  Perfil financeiro: "${account.name}" (invalid)`);
    }
  }

  ctx.financialProfiles = _applyProfileBatch(cached, { attemptedAt: now.toISOString(), successes, failures }, now);

  // Uma resposta parcial não é uma fotografia comparável do tick. Os perfis
  // saudáveis acima continuam válidos, mas conferir apenas o subconjunto
  // disponível criaria um fingerprint incompleto (ou até um falso "ok" vazio)
  // e poderia avançar/limpar os gates de uma divergência legítima.
  if ([...fetched.failures.values()].includes('unavailable')) {
    warn('⚠️  Verificação de saldo: coleta incompleta na Pluggy');
    return;
  }

  await _reportBalanceDrift(ctx, fetched.accounts, now);
}

/**
 * Confere o razão contra a coleta completa do tick e decide o alerta. Separado
 * de `doBalanceCheck` só por tamanho: a ordem dos gates mora inteira aqui.
 * @param {any} ctx
 * @param {Map<string, PluggyAccountSnapshot>} bankBalances
 * @param {Date} now
 */
async function _reportBalanceDrift(ctx, bankBalances, now) {
  const check = checkBalanceDrift(bankBalances, {
    deferred: deferredBalanceAccounts(config.actualBudget.contas, now),
  });
  ctx.balanceDrift = check;
  if (!check.available) {
    warn('⚠️  Verificação de saldo: orçamento ilegível');
    return;
  }
  // O último resultado comparável fica para as pendências do Dashboard; falha
  // de escrita não derruba a guarda nem o alerta.
  if (!DRY_RUN) {
    try { balanceCheckStore.record(check, now); }
    catch (e) { warn(`⚠️  Verificação de saldo: resultado não gravado (${errMsg(e)})`); }
  }
  for (const u of check.unmatched)
    warn(`⚠️  Conta "${u.name}" não tem contraparte na Pluggy — saldo não conferido`);
  for (const linha of describeDeferredDrift(check))
    log(`⏸️  Extrato só em dia útil, sem alerta até lá: ${linha}`);

  if (check.ok) {
    log(`💰 Saldo confere com o banco em ${check.compared} conta(s)`);
    // Voltou a bater: limpa as duas marcas, para a mesma divergência voltar a
    // alertar se reaparecer. Com conta adiada ainda divergente, não limpa: a
    // divergência dela já alertada perderia a memória e realertaria no dia útil.
    if (!DRY_RUN && !check.deferred.length) {
      markBalanceDriftSeen(null);
      markBalanceDriftAlerted(null);
    }
    return;
  }

  const linhas = describeBalanceDrift(check);
  warn('⚠️  Saldo do razão diverge do banco:');
  for (const linha of linhas) warn(`  • ${linha}`);

  if (DRY_RUN || NO_NOTIFY) return;
  // Lê o estado ANTES de gravar a nova observação: invertido, a primeira
  // aparição já contaria como a segunda e a regra dos dois ticks morreria.
  const alertar = shouldSendBalanceDriftAlert(check.fingerprint);
  markBalanceDriftSeen(check.fingerprint);
  if (!alertar) return;

  await _sendLocalizedAlert('balanceDrift.title', 'balanceDrift.body', { lines: linhas.join('\n\n') });
  markBalanceDriftAlerted(check.fingerprint);
}

/**
 * Compras da Wallet que não acharam a importação bancária depois de N dias.
 * Só avisa: não apaga, não altera e não tenta casar nada. A causa comum é a
 * compra parcelada (a Wallet manda o total, o banco manda a parcela), o
 * estorno (o banco credita em vez de debitar) ou o cartão sem sync.
 * @param {any} ctx
 */
async function doCapturaSemPar(ctx) {
  ctx.capturaSemPar = [];
  let itens;
  try { itens = await require('../daemon/captura.js').createCaptura().semPar(); }
  catch (e) { warn(`⚠️  Captura pelo iPhone: não foi possível conferir os pares (${errMsg(e)})`); return; }
  ctx.capturaSemPar = itens;
  if (!itens.length || DRY_RUN || NO_NOTIFY) return;
  const fingerprint = require('node:crypto').createHash('sha256')
    .update(JSON.stringify(itens.map(i => [i.txId, i.dia]))).digest('hex');
  if (!shouldSendCapturaSemParAlert(fingerprint)) return;
  const context = _alertContext();
  const linhas = itens.map(i => context.t('notifications:lines.capturaSemPar', {
    date: context.fmt.fmtDayMonth(i.dia),
    name: i.estabelecimento,
    amount: context.fmt.fmtBRL(Math.abs(i.valor)),
  }));
  warn(`⚠️  Captura pelo iPhone: ${itens.length} compra(s) sem par na importação bancária`);
  await _sendLocalizedAlert('capturaSemPar.title', 'capturaSemPar.body', { lines: linhas.join('\n') });
  markCapturaSemParAlerted(fingerprint);
}

// Anomalias locais são determinísticas e persistem no SQLite; por isso não
// usam o gate de dois ticks do saldo. A fase permanece somente leitura.
async function doImportIntegrityCheck(ctx) {
  const result = inspectLocalImports();
  ctx.importIntegrity = result;
  if (result.status === 'unavailable') {
    warn(`⚠️ Integridade de importações indisponível: ${result.error || 'fonte local ilegível'}`);
    return;
  }
  if (result.status === 'ok') {
    if (!DRY_RUN) markImportIntegrityKeys([]);
    return;
  }
  warn(`⚠️ Integridade de importações: ${result.anomalies.length} anomalia(s)`);

  // Alertam a fusão e os artefatos de fatura do cartão (`alertableAnomalies`).
  // As checagens de identidade cobrem o bug adjacente
  // (importação duplicada) e ficam no relatório — misturá-las no Pushover é o
  // caminho para o alerta que sempre grita, que é alerta desligado.
  const alertable = alertableAnomalies(result.anomalies);
  if (!alertable.length) {
    if (!DRY_RUN) markImportIntegrityKeys([]);
    return;
  }
  if (DRY_RUN || NO_NOTIFY) return;
  // Só os achados novos: um achado novo não reenvia os antigos.
  const keys = alertable.map(anomalyKey);
  const fresh = new Set(newImportIntegrityKeys(keys, importIntegrityFingerprint(alertable)));
  if (fresh.size > 0) {
    const details = describeAlertableAnomalies(alertable.filter(a => fresh.has(anomalyKey(a))));
    await _sendLocalizedAlert('importIntegrity.title', 'importIntegrity.body', { details });
  }
  markImportIntegrityKeys(keys);
}

function dailyReportDue() {
  return FORCE_DAILY || (!ANY_EMAIL_FLAG && shouldSendDailyEmail());
}

/** Fontes de propostas de conciliação: nome na mensagem, fase, carimbo diário e como carregar o reconciliador.
 * `blockCodes`: falhas que encerram a etapa do dia sem nova tentativa (a sessão não é tocada). */
const PROPOSAL_SOURCES = {
  meli: { label: 'Mercado Livre', phase: 'meliProposals', stateKey: 'lastMeliProposals', blockCodes: [],
    load: () => require('../daemon/mercado-livre-http.js').getReconciler() },
  amazon: { label: 'Amazon', phase: 'amazonProposals', stateKey: 'lastAmazonProposals',
    blockCodes: ['AMAZON_SESSION_INVALID', 'AMAZON_VERIFICATION_REQUIRED', 'AMAZON_RATE_LIMITED'],
    load: () => require('../daemon/amazon-http.js').getReconciler(),
    sessionSavedAt: () => require('../daemon/amazon-http.js').getSessionSavedAt() },
};

/** Bloqueio do dia registrado: a fonte não é consultada de novo até o dia seguinte ou até salvarem uma
 * sessão nova depois dele. Bloqueio de outro dia não impede a consulta de hoje.
 * @param {any} state @param {typeof PROPOSAL_SOURCES[keyof typeof PROPOSAL_SOURCES]} source */
function blockedToday(state, source) {
  const block = state[`${source.stateKey}Block`];
  if (!block || typeof block.at !== 'string' || !source.blockCodes.includes(block.code)) return false;
  if (dates.isoDate(new Date(block.at)) !== dates.isoDate()) return false;
  const savedAt = 'sessionSavedAt' in source ? source.sessionSavedAt() : null;
  return !(savedAt && savedAt > block.at);
}

/** Registra o último instante de uma consulta bem-sucedida e, quando houver, o último bloqueio.
 * `block: null` limpa o bloqueio anterior; falha transitória não chama esta função.
 * @param {typeof PROPOSAL_SOURCES[keyof typeof PROPOSAL_SOURCES]} source @param {string | null} blockCode */
function recordProposals(source, blockCode) {
  const at = new Date().toISOString();
  if (blockCode) return saveState({ [`${source.stateKey}Block`]: { code: blockCode, at } });
  saveState({ [source.stateKey]: at, [`${source.stateKey}Block`]: null });
}

/** Propostas de uma fonte em toda sincronização completa, só com a integração conectada e sem bloqueio
 * pendente no dia. Escreve apenas no SQLite da conexão (nunca em lançamento); a falha da fonte registra o
 * código e a sincronização segue.
 * @param {SyncCtx} ctx @param {typeof PROPOSAL_SOURCES[keyof typeof PROPOSAL_SOURCES]} source
 * @param {{sync: () => Promise<any>}} [reconciler] */
async function syncProposals(ctx, source, reconciler) {
  if (DRY_RUN || blockedToday(loadState(), source)) return;
  const { syncSafely } = require('../integrations/mercado-livre-reconcile.js');
  // O tick do daemon já roda as fases sob `withSdkGate`; nesse caso a fase não
  // readquire a trava (seria ocupada por ela mesma), mas continua protegida.
  const release = ctx.sdkGateHeld ? null : require('../daemon/sdk-gate.js').tryAcquireSdk();
  if (!ctx.sdkGateHeld && !release) {
    warn(`⚠️  ${source.label}: SDK ocupado, propostas ficam para a próxima execução`);
    ctx.warnings.push({ phase: source.phase, msg: 'sdk_busy' });
    return;
  }
  let result;
  try {
    result = await syncSafely(reconciler || source.load());
  } finally { release?.(); }
  const blocked = source.blockCodes.includes(result.code) || source.blockCodes.includes(result.stoppedBy);
  if (result.status === 'failed') {
    warn(`⚠️  ${source.label}: propostas não atualizadas (${result.code})`);
    ctx.warnings.push({ phase: source.phase, msg: result.code });
    if (blocked) recordProposals(source, result.code);
    return;
  }
  if (result.status !== 'ok') return;
  log(`\n🛒 ${source.label}: ${result.orders} compra(s) conferida(s)${result.stoppedBy ? ` — parou em ${result.stoppedBy}, retoma na próxima` : ''}`);
  recordProposals(source, blocked ? result.stoppedBy || result.code : null);
}

/** @param {SyncCtx} ctx @param {{sync: () => Promise<any>}} [reconciler] */
const doMeliProposals = (ctx, reconciler) => syncProposals(ctx, PROPOSAL_SOURCES.meli, reconciler);

/** @param {SyncCtx} ctx @param {{sync: () => Promise<any>}} [reconciler] */
const doAmazonProposals = (ctx, reconciler) => syncProposals(ctx, PROPOSAL_SOURCES.amazon, reconciler);

async function doDailyImportReconcile(ctx) {
  if (MORNING_ONLY || !dailyReportDue()) { ctx.importIntegrityExternal = null; return; }
  if (!config.pluggy.clientId || !config.pluggy.clientSecret || !ctx.bankSync?.attempted) {
    ctx.importIntegrityExternal = { status: 'unavailable', anomalies: [], results: [], fingerprint: null, coverage: 0, complete: false, reason: 'sync não confirmado' };
    return;
  }
  try {
    const accounts = listPluggyAccounts().map(account => ({ id: account.id, pluggyId: account.pluggyId }));
    // O snapshot do bankSync não carrega o tipo da conta; ele vem do
    // `balanceCheck`, que já pagou o `GET /accounts/{id}`. Sem o tipo a conta é
    // pulada lá dentro — cartão tem sinal invertido e adivinhar geraria
    // `misplaced` em toda transação de fatura.
    const types = ctx.pluggyAccountTypes || {};
    const accountSnapshots = Object.fromEntries(
      Object.entries(ctx.bankSync.accounts).map(([id, snap]) =>
        [id, { .../** @type {any} */ (snap), type: types[id] }]));
    const result = await reconcilePluggyImports({
      accounts, accountSnapshots, auditoria: { gatilho: 'tick' },
    });
    if (result.skippedNoType?.length)
      warn(`⚠️  Reconciliação diária: ${result.skippedNoType.length} conta(s) sem tipo Pluggy — puladas`);
    ctx.importIntegrityExternal = result;
    if (result.escalated && !DRY_RUN && !NO_NOTIFY) {
      await _sendLocalizedAlert('pluggyEscalated.title', 'pluggyEscalated.body');
    }
  } catch (error) {
    ctx.importIntegrityExternal = { status: 'unavailable', anomalies: [], results: [], fingerprint: null, coverage: 0, complete: false, error: errMsg(error) };
  }
}

async function doAccountSnapshot(ctx) {
  log('\n📊 Lendo saldos atuais...');
  ctx.balances = {};
  // Indicação explícita de sucesso: um mapa vazio pode ser leitura válida (sem
  // contas) OU consequência do catch abaixo. A reconciliação do sino só pode
  // resolver `negative`/`overdraft` no primeiro caso.
  ctx.balancesRead = false;
  try { ctx.balances = await fetchBalances(); ctx.balancesRead = true; }
  catch (e) { log(`  ⚠️  não foi possível ler saldos: ${errMsg(e)}`); }

  let onBudgetIds;
  try { onBudgetIds = await getOnBudgetAccountIds(); }
  catch { onBudgetIds = new Set(config.actualBudget.accounts.map(a => a.id)); }
  ctx.onBudgetIds    = onBudgetIds;
  ctx.reportAccounts = filterOnBudgetAccounts(config.actualBudget.accounts, onBudgetIds);

  ctx.onBudgetBalances  = {};
  for (const acct of ctx.reportAccounts) {
    if (ctx.balances[acct.id]) ctx.onBudgetBalances[acct.id] = ctx.balances[acct.id];
  }
  ctx.offBudgetBalances = {};
  for (const acct of config.actualBudget.accounts.filter(a => !onBudgetIds.has(a.id))) {
    if (ctx.balances[acct.id]) ctx.offBudgetBalances[acct.id] = ctx.balances[acct.id];
  }
}

async function doStaleCheck(ctx) {
  ctx.staleAccounts = [];
  try { ctx.staleAccounts = await checkStaleAccounts(ctx.reportAccounts); }
  catch (e) { warn(`⚠️  Verificação de contas estagnadas falhou: ${errMsg(e)}`); ctx.warnings.push({ phase: 'staleCheck', msg: errMsg(e) }); }
  if (ctx.staleAccounts.length > 0)
    warn(`\n⚠️  Sem transações nos últimos ${config.limits.staleAccountDays} dias: ${ctx.staleAccounts.join(', ')}`);
}

// Dívida sem Pluggy (Financiamento, CREDORA) só anda por lançamento manual: avisa
// quando o razão passa de um ciclo sem prestação lançada. Regra no módulo.
function doStaleDebtCheck(ctx) {
  ctx.staleDebts = [];
  try {
    ctx.staleDebts = fetchManualDebtFreshness(config.actualBudget.contas).filter(d => d.stale);
    _markAlertSource(ctx, 'stale-debt');
  } catch (e) {
    warn(`⚠️  Verificação de dívida desatualizada falhou: ${errMsg(e)}`);
    ctx.warnings.push({ phase: 'staleDebtCheck', msg: errMsg(e) });
  }
  for (const d of ctx.staleDebts)
    warn(`⏳ ${d.rotulo}: último lançamento ${d.lastEntryDate ?? 'nenhum'}${d.daysSince != null ? ` (${d.daysSince} dias)` : ''}`);
}

// O líquido de cada holerite contra o crédito de salário no extrato: divergência ou crédito ausente
// vira alerta acionável (a impressão digital em `lib/state.js` não repete o mesmo episódio).
function doPayslipCreditCheck(ctx) {
  ctx.payslipCredits = [];
  try {
    const { payslipStore } = require('../actual/holerite.js');
    const { checkPayslipCredits, payslipCreditAlerts } = require('../actual/holerite-conferencia.js');
    const doc = payslipStore.read();
    // Sem holerite não há condição a conferir: a fonte foi lida com sucesso.
    if (!Object.keys(doc.holerites).length) { _markAlertSource(ctx, 'holerite'); return; }
    const today = todayStr();
    const items = require('../actual/db.js').withDb(db => checkPayslipCredits({ doc, db, today }));
    ctx.payslipCredits = payslipCreditAlerts({ items, today }).alerts;
    _markAlertSource(ctx, 'holerite');
  } catch (e) {
    warn(`⚠️  Conferência do crédito do holerite falhou: ${errMsg(e)}`);
    ctx.warnings.push({ phase: 'payslipCreditCheck', msg: errMsg(e) });
  }
  for (const a of ctx.payslipCredits)
    warn(`🧾 Holerite ${a.month} (${a.tipo}): crédito ${a.status === 'missing' ? 'ausente' : 'diferente do líquido'}`);
}

async function doScheduleCheck(ctx) {
  ctx.isFirstRunToday  = isFirstRunOfDay();
  ctx.scheduleInfo     = null;
  ctx.overdueSchedules = [];
  try {
    const todaySchedules = await fetchTodaySchedules();
    if (todaySchedules.length > 0) {
      ctx.scheduleInfo = {
        isFirstRun: ctx.isFirstRunToday,
        schedules: todaySchedules.map(s => ({
          name: s.name, amount: s.amount, paid: s.paid, transfer: s.transfer,
        })),
      };
      const pending = todaySchedules.filter(s => !s.paid);
      if (pending.length > 0) {
        log(`\n📅 ${pending.length} agendamento(s) pendente(s) hoje:`);
        for (const s of pending) log(`  • ${s.name}: ${formatAmount(Math.abs(s.amount))}`);
      }
    }
    ctx.overdueSchedules = await fetchOverdueSchedules();
    _markAlertSource(ctx, 'overdue');
    if (ctx.overdueSchedules.length > 0) {
      log(`\n🔴 ${ctx.overdueSchedules.length} agendamento(s) atrasado(s):`);
      for (const s of ctx.overdueSchedules)
        log(`  • ${s.name}: ${formatAmount(Math.abs(s.amount))} (${s.daysLate}d atraso)`);
    }
  } catch (e) { warn(`⚠️  Agendamentos não verificados: ${errMsg(e)}`); ctx.warnings.push({ phase: 'scheduleCheck', msg: errMsg(e) }); }
}

async function doDaySummary(ctx) {
  ctx.daySummary               = null;
  ctx.uncategorizedSuggestions = null;
  ctx.categorizedApplied       = null;
  ctx.atypicalTxns             = [];
  ctx.categorizationRate       = null;
  const context = createLocaleContext(config.localization.locale);
  const trace = _traceAutomacao(ctx);

  try {
    const todayTxns = await fetchTodayTransactions(ctx.reportAccounts);
    // Sem transações hoje não há compra fora do padrão a apontar.
    if (todayTxns.length === 0) _markAlertSource(ctx, 'atypical');
    if (todayTxns.length > 0) {
      ctx.daySummary = buildDaySummary(todayTxns);
      log(`\n💰 Resumo do dia: ${ctx.daySummary.txnCount} transação(ões)`);
      if (ctx.daySummary.totalIncome) log(`  📈 Entradas: ${formatAmount(ctx.daySummary.totalIncome)}`);
      if (ctx.daySummary.totalSpent)  log(`  📉 Saídas:   ${formatAmount(ctx.daySummary.totalSpent)}`);
      if (ctx.daySummary.byCategory.length > 0) {
        log('  Por categoria:');
        for (const { cat, amount } of ctx.daySummary.byCategory)
          log(`    • ${cat}: ${formatAmount(amount)}`);
      }
      const uncategorized = extractUncategorized(todayTxns);
      if (uncategorized.length > 0) {
        log(`\n🏷️  ${uncategorized.length} transação(ões) sem categoria:`);
        for (const t of uncategorized)
          log(`  • ${t.account} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${t.notes || t.payee || 'sem descrição'}`);
        if (llmConfigured(config.llm)) {
          log('  🤖 Sugerindo categorias...');
          let observacaoIa = null;
          ctx.uncategorizedSuggestions = await suggestCategories(uncategorized, context,
            { onObservacao: value => { observacaoIa = value; } });
          if (ctx.uncategorizedSuggestions) {
            for (const s of ctx.uncategorizedSuggestions)
              log(`  📝 ${s.description} → ${s.categoryName} (${s.confidence})`);
            if (config.llm.autoCategorize === 'apply') {
              try {
                const res = await applyCategorizations(ctx.uncategorizedSuggestions, { minConfidence: config.llm.autoCategorizeMinConfidence });
                ctx.categorizedApplied = res;
                registrarAutomacoesDaIA(trace, { transacoes: uncategorized,
                  versaoPipeline: PIPELINE_VERSION, resultado: res, observacao: observacaoIa });
                if (res.applied.length > 0)
                  log(`  ✅ ${res.applied.length} categoria(s) ${res.dryRun ? '(dry-run, não gravado) ' : ''}aplicada(s): ${res.applied.map(a => `${a.description}→${a.categoryName}`).join(', ')}`);
                if (res.skipped.length > 0)
                  log(`  ⏭️  ${res.skipped.length} não aplicada(s) (confiança/match)`);
                try { recordAiCategorizations(res); }
                catch (e) { warn(`⚠️  Origem das categorias da IA não registrada: ${errMsg(e)}`); ctx.warnings.push({ phase: 'aiCategorizationOrigin', msg: errMsg(e) }); }
              } catch (e) {
                registrarAutomacoesDaIA(trace, { transacoes: uncategorized,
                  versaoPipeline: PIPELINE_VERSION, falha: 'erro_ao_gravar', observacao: observacaoIa });
                warn(`⚠️  Auto-categorização falhou: ${errMsg(e)}`);
                ctx.warnings.push({ phase: 'autoCategorize', msg: errMsg(e) });
              }
            } else {
              registrarAutomacoesDaIA(trace, { transacoes: uncategorized,
                versaoPipeline: PIPELINE_VERSION, motivoPulado: 'auto_categorizacao_desligada',
                observacao: observacaoIa });
            }
          } else {
            registrarAutomacoesDaIA(trace, { transacoes: uncategorized,
              versaoPipeline: PIPELINE_VERSION, motivoPulado: 'sem_sugestao',
              observacao: observacaoIa });
          }
        } else {
          registrarAutomacoesDaIA(trace, { transacoes: uncategorized,
            versaoPipeline: PIPELINE_VERSION, motivoPulado: 'llm_nao_configurado' });
        }
      }
      try {
        ctx.atypicalTxns = fetchOutliers(new Date(), { days: 1 }).items;
        _markAlertSource(ctx, 'atypical');
        if (ctx.atypicalTxns.length > 0) {
          log(`\n⚠️  ${ctx.atypicalTxns.length} compra(s) fora do padrão hoje:`);
          for (const a of ctx.atypicalTxns)
            log(`  • ${a.category}: ${formatAmount(a.amount)} (${fmtMultiple(a.ratio)} a mediana ${formatAmount(a.median)})`);
        }
      } catch (e) { warn(`⚠️  Detecção de compras fora do padrão falhou: ${errMsg(e)}`); }
    }
  } catch (e) { warn(`⚠️  Análise de transações do dia falhou: ${errMsg(e)}`); ctx.warnings.push({ phase: 'daySummary', msg: errMsg(e) }); }

  if (!DRY_RUN) markDayRun();

  try { ctx.categorizationRate = await fetchMonthCategorizationRate(ctx.reportAccounts); }
  catch (e) { warn(`⚠️  Taxa de categorização não calculada: ${errMsg(e)}`); }
  if (ctx.categorizationRate?.uncategorized > 0)
    log(`\n🏷️  Mês: ${ctx.categorizationRate.uncategorized}/${ctx.categorizationRate.total} transações sem categoria (${Math.round(ctx.categorizationRate.rate * 100)}%)`);
}

async function doMonthlyReport(ctx) {
  ctx.monthlyExtras = null;
  try {
    ctx.monthlyExtras = await fetchMonthlyReportExtras({
      ...big4Cfg(),
      investmentTarget:    config.actualBudget.investmentTarget,
      savingsTarget:       config.actualBudget.savingsTarget,
      reserveTargetMonths: config.actualBudget.reserveTargetMonths,
      budgetContextByMonth: ctx.budgetContext?.snapshots || null,
    });
  } catch (e) { warn(`⚠️  Executivo mensal não carregado: ${errMsg(e)}`); ctx.warnings.push({ phase: 'monthlyReport', msg: errMsg(e) }); }

  const { netWorthHistory } =
    buildMonthlyReport(ctx.onBudgetBalances, ctx.offBudgetBalances, ctx.monthlyExtras, new Date(),
      { ptax: _ptaxAtual(ctx) });
  ctx.netWorthHistory = netWorthHistory;

  // Dados da semana (janela móvel de 7 dias) são buscados sempre — alimentam a
  // seção "Semana" do KPI no Pushover em qualquer execução.
  ctx.weeklyReport = null;
  try {
    ctx.weeklyReport = fetchWeeklyReport();
  } catch (e) { warn(`⚠️  Revisão semanal falhou: ${errMsg(e)}`); }

  // A revisão semanal formal (stdout WEEKLY_TOTAL:/WEEKLY_CAT:) segue restrita à
  // primeira execução de segunda-feira de manhã.
  if (ctx.weeklyReport && (FORCE || shouldEmitWeeklyReport())) {
    buildWeeklyReport(ctx.weeklyReport);
    if (!DRY_RUN) markWeeklyReportSent();
  }

  // balanceCheck já resolveu ctx.financialProfiles, mas com ledgerBalances
  // vazio — naquele ponto do pipeline onBudgetBalances/offBudgetBalances ainda
  // não existem. Aqui os saldos reais estão disponíveis, então resolvemos de
  // novo: é o que faz ledgerOverdraftUsed (actual/financial-profile.js) estimar
  // o uso de cheque especial quando a Pluggy não reportou um valor direto.
  // ledgerBalances é Record<id, number> — ctx.onBudgetBalances/offBudgetBalances
  // guardam {name, balance} por id, então precisa extrair só o balance.
  /** @type {Record<string, number>} */
  const ledgerBalances = {};
  for (const [id, a] of Object.entries({ ...ctx.onBudgetBalances, ...ctx.offBudgetBalances })) {
    ledgerBalances[id] = a.balance;
  }
  let usageById = new Map();
  try {
    usageById = require('../actual/credito-curto-prazo.js').fetchLast30dUsage(
      Object.keys(ledgerBalances).concat((config.actualBudget.contas || []).map(conta => conta.id)), { now: new Date() });
  } catch { usageById = new Map(); }
  const financialProfiles = resolveFinancialProfiles({
    document: financialProfileStore.read(),
    configuredAccounts: config.actualBudget.contas,
    ledgerBalances,
    now: new Date(),
    overdraftUsageById: usageById,
    cardUsageById: usageById,
  });
  ctx.financialProfiles = financialProfiles;
  _markCreditSignals(ctx);
  const { overdraftAccounts, creditCardAccounts, loanAccounts, negativeAccounts } =
    classifyNegativeAccounts(ctx.onBudgetBalances, ctx.offBudgetBalances, financialProfiles);
  ctx.overdraftAccounts  = overdraftAccounts;
  ctx.creditCardAccounts = creditCardAccounts;
  ctx.loanAccounts       = loanAccounts;
  ctx.negativeAccounts   = negativeAccounts;
  // Só uma leitura BEM-SUCEDIDA confere as fontes: com `fetchBalances` falho
  // os mapas ficam vazios por indisponibilidade, e marcar como conferido
  // resolveria os alertas de saldo enquanto o razão está ilegível. Leitura
  // vazia de verdade (`balancesRead`) continua resolvendo normalmente.
  if (ctx.balancesRead) {
    _markAlertSource(ctx, 'overdraft');
    _markAlertSource(ctx, 'negative');
  }

  if (negativeAccounts.length > 0)
    warn(`\n⚠️  Saldo negativo: ${negativeAccounts.map(a => {
      const tag = a.tier === 'estouro' ? ' [LIMITE CHEQUE ESPECIAL ESTOURADO]' : '';
      return `${a.name} (${formatAmount(a.balance, accountCurrency(a.name))})${tag}`;
    }).join(', ')}`);
  const overdraftInUse = overdraftInUseAccounts(overdraftAccounts);
  if (overdraftInUse.length > 0) {
    const labels = { ok: 'ℹ️', atencao: '⚠️', critico: '🚨', unknown: 'ℹ️' };
    warn(`\n${labels[overdraftInUse[0].tier] || 'ℹ️'}  Cheque especial em uso: ${overdraftInUse.map(a => {
      const bal = formatAmount(a.balance, accountCurrency(a.name));
      if (a.limit && a.pct !== null)
        return `${a.name} ${bal} — ${Math.round(a.pct * 100)}% do limite ${formatAmount(a.limit)}`;
      return `${a.name} (${bal})`;
    }).join(', ')}`);
  }
  if (creditCardAccounts.length > 0)
    warn(`\nℹ️  ${cardLimitLogLine(creditCardAccounts, financialProfiles,
      (cents, card) => formatAmount(cents, accountCurrency(card.name)))}`);
  if (loanAccounts.length > 0)
    warn(`\nℹ️  Empréstimo em amortização: ${loanAccounts.map(a => `${a.name} (${formatAmount(a.balance, accountCurrency(a.name))})`).join(', ')}`);
}

async function doBudgetContext(ctx) {
  ctx.budgetContext = null;
  try {
    const now = new Date();
    const months = Array.from({ length: 13 }, (_, index) =>
      dates.monthKey(new Date(now.getFullYear(), now.getMonth() - 12 + index, 1)));
    ctx.budgetContext = await loadBudgetContext(months);
  } catch (e) {
    const m = errMsg(e);
    warn(`⚠️  Contexto do orçamento não carregado: ${m}`);
    ctx.warnings.push({ phase: 'budgetContext', msg: m });
  }
}

async function doDailyBudget(ctx) {
  ctx.budgetMonth    = null;
  ctx.monthSchedules = [];
  ctx.dailyBudget    = null;
  ctx.overBudget     = { total: 0, categories: [] };
  try {
    const month = dates.monthKey();
    // Keep the raw month as an identity/compatibility shell even when the
    // canonical snapshot is unavailable. Envelope consumers must still see
    // the explicit unavailable state instead of losing the whole summary.
    ctx.budgetMonth    = ctx.budgetContext?.rawByMonth?.get?.(month) || null;
    ctx.monthSchedules = fetchPendingMonthSchedules();
  } catch (e) { const m = errMsg(e); warn(`⚠️  Budget do mês não carregado: ${m}`); ctx.warnings.push({ phase: 'dailyBudget', msg: m }); }

  let goals = dailyBudgetGoals(null);
  try {
    const scheduledIncome = sumScheduledIncome(ctx.monthSchedules);
    const spending = fetchMonthlySpendingReport(dates.monthKey(), undefined, scheduledIncome, {
      budgetSnapshot: ctx.budgetContext?.snapshots?.get?.(dates.monthKey()) || null,
    });
    goals = dailyBudgetGoals(spending);
    // O conjunto "acima do orçado / envelope negativo" do mês, da MESMA fonte do
    // banner "Despesas excedidas" do Plano. O matinal lê daqui — sem os pisos de
    // ruído de `computePredictiveAlerts`, que servem às linhas `emRitmo`/`subFinanciado`.
    ctx.overBudget = spending?.overBudget ?? { total: 0, categories: [] };
  } catch (e) {
    warn(`⚠️  Aportes do mês indisponíveis para a folga diária: ${errMsg(e)}`);
  }

  const isEnvelope = ctx.budgetContext?.mode === 'envelope';
  if (isEnvelope) {
    ctx.dailyBudget = computeDailyBudgetEnvelope({
      snapshot: ctx.budgetContext?.snapshots?.get?.(dates.monthKey()),
      schedules: ctx.monthSchedules,
      categories: config.actualBudget.envelopeDailyCategories,
      onBudgetBalances: ctx.onBudgetBalances,
    });
  } else {
    // Folga até o salário: a mesma leitura do Dashboard. Sem posição ou eventos
    // legíveis não há folga — e-mail e log dizem nada em vez de uma regra de reserva.
    try { ctx.dailyBudget = fetchDailyBudgetTracking(goals); }
    catch (e) {
      const m = errMsg(e);
      warn(`⚠️  Folga até o salário indisponível: ${m}`);
      ctx.warnings.push({ phase: 'dailyBudget', msg: m });
    }
  }
  const folga = ctx.dailyBudget;
  if (folga?.mode === 'envelope' && folga.available !== true) {
    log(`\n📆 Folga diária Envelope indisponível: ${folga.reason}`);
  } else if (typeof folga?.perDay === 'number') {
    const total = folga.mode === 'envelope' ? folga.components?.available : folga.available;
    log(`\n📆 Folga diária: ${formatAmount(folga.perDay)}/dia pelos próximos ${folga.daysRemaining} dia(s) (folga ${formatAmount(total)})`);
  } else if (typeof folga?.available === 'number') {
    log(`\n📆 Sem folga até ${folga.until}: faltam ${formatAmount(-folga.available)}`);
  }
}

// Estouro projetado por categoria: conteúdo da Agenda do dia, que lê
// `ctx.predictiveAlerts`. Não é anunciado por push.
async function doPredictiveAlerts(ctx) {
  ctx.predictiveAlerts = [];
  if (!ctx.budgetMonth) return;
  try {
    const historyMap = fetchCategoryHistoryForPrediction();
    const isEnvelope = ctx.budgetContext?.mode === 'envelope';
    const alertBudget = isEnvelope
      ? ctx.budgetContext?.snapshots?.get?.(ctx.budgetMonth.month) || null
      : ctx.budgetMonth;
    const alerts = isEnvelope
      ? (computeEnvelopePredictiveAlerts?.(alertBudget, new Date(), historyMap) || [])
      : computePredictiveAlerts(alertBudget, new Date(), historyMap);
    if (alerts.length === 0) return;
    ctx.predictiveAlerts = alerts;
    log(`\n⚠️  ${alerts.length} categoria(s) com estouro de orçamento:`);
    for (const a of alerts) {
      const usage = a.pctUsed == null ? 'sem capacidade' : `${Math.round(a.pctUsed * 100)}% usado`;
      log(`  • ${a.category}: ${usage}, ${a.kind === 'estourado' || a.kind === 'overspent' ? 'já estourou' : 'projetado'} +${formatAmount(a.overrun)}`);
    }
  } catch (e) { warn(`⚠️  Alertas preditivos falhou: ${errMsg(e)}`); ctx.warnings.push({ phase: 'predictiveAlerts', msg: errMsg(e) }); }
}

async function doSavingsRate(ctx) {
  try {
    const scheduledIncome = sumScheduledIncome(fetchPendingMonthSchedules());
    const report = fetchMonthlySpendingReport(dates.monthKey(), undefined, scheduledIncome, {
      budgetSnapshot: ctx.budgetContext?.snapshots?.get?.(dates.monthKey()) || null,
    });
    ctx.savingsRate = computeSavingsRate(report);
  } catch (e) {
    warn(`⚠️  Savings Rate falhou: ${errMsg(e)}`);
    ctx.savingsRate = null;
  }
}

async function doForwardLooking(ctx) {
  ctx.debtTimeline          = [];
  ctx.cashFlowPivots        = [];
  ctx.incomeTarget          = null;
  ctx.incomeBreakdown       = null;
  try { ctx.debtTimeline = await fetchDebtTimeline(); }
  catch (e) { warn(`⚠️  Timeline de dívidas falhou: ${errMsg(e)}`); }
  ctx.cashFlowPivots = detectCashFlowPivots(ctx.debtTimeline);

  if (ctx.budgetMonth) {
    try {
      const snapshot = ctx.budgetContext?.snapshots?.get?.(ctx.budgetMonth.month) || null;
      ctx.incomeBreakdown = fetchIncomeBreakdown(ctx.budgetMonth.month, {
        snapshot,
        schedules: ctx.monthSchedules,
        openings: snapshot ? fetchMonthExclusions(ctx.budgetMonth.month).openings : undefined,
      });
      const received = ctx.incomeBreakdown.reduce((sum, row) => sum + (row.received || 0), 0);
      const budgeted = ctx.incomeBreakdown.reduce((sum, row) => sum + (row.budgeted || 0), 0);
      ctx.incomeExpectation = buildIncomeExpectation({
        mode: snapshot?.mode || 'tracking',
        received,
        budgeted,
        scheduled: sumScheduledIncome(ctx.monthSchedules),
        partial: dates.monthKey() === ctx.budgetMonth.month,
        categories: ctx.incomeBreakdown,
      });
    }
    catch (e) { warn(`⚠️  Breakdown de receita falhou: ${errMsg(e)}`); }
  }

  if (ctx.monthlyExtras?.big4?.fixed?.amount > 0 && ctx.budgetMonth) {
    const expectedIncome = ctx.incomeExpectation?.expected ?? 0;
    ctx.incomeTarget = computeIncomeTarget(
      ctx.monthlyExtras.big4.fixed.amount,
      config.actualBudget.fixedRatioMax,
      ctx.budgetMonth.totalIncome || 0,
      expectedIncome,
    );
  }
}

// ─── AÇÕES ────────────────────────────────────────────────────────────────────

async function doMorningBriefing(ctx) {
  const shouldSend = (FORCE_MORNING || (!ANY_EMAIL_FLAG && shouldSendMorningBriefing())) &&
    config.email.smtpHost && wantsChannel('morning', 'email');
  if (!shouldSend) return;
  try {
    const { sendMorningBriefing } = require('../email');
    const favoriteIds = loadPreferences().favoriteAccounts;
    const { onBudget, creditCards, loans, foreign, favorites, accountBalances } = fetchMorningBriefingData(favoriteIds);
    const briefingData = {
      date:               todayStr(),
      schedules:          ctx.scheduleInfo?.schedules || [],
      overdueSchedules:   ctx.overdueSchedules,
      closedBillCards:    ctx.closedBillCards ?? [],
      onBudgetBalances:   onBudget,
      overdraftInUse:     overdraftInUseAccounts(ctx.overdraftAccounts),
      creditCardInUse:    ctx.creditCardAccounts,
      creditCardBalances: creditCards,
      loanBalances:       loans,
      foreignBalances:    foreign,
      favoriteBalances:   favorites,
      accountBalances,
      dailyBudget:        ctx.dailyBudget,
      predictiveAlerts:   ctx.predictiveAlerts ?? [],
      overBudget:         ctx.overBudget ?? { total: 0, categories: [] },
      budgetMode:         ctx.budgetContext?.mode === 'envelope' ? 'envelope' : 'tracking',
      dataNotice:         { pluggyStale: Boolean(ctx.pluggyStale), late: isReportLate('morning') },
    };
    if (!DRY_RUN) {
      await sendMorningBriefing(config.email, briefingData, emailLocaleContext());
      _emailSent(ctx, 'morning');
      _recordReportEmail('morning', { date: briefingData.date });
      if (!FORCE_MORNING) markMorningBriefingSent();
    } else {
      log('📧 [dry-run] Agenda do dia não enviada.');
    }
  } catch (e) {
    warn(`⚠️  Agenda do dia falhou: ${errMsg(e)}`);
    const line = _emailFailureLine(e, 'morning', !FORCE_MORNING);
    ctx.warnings.push({ phase: 'morningBriefing', msg: errMsg(e), line });
  }
}

/**
 * Linha do alerta para falha no envio de um relatório; `undefined` quando o erro
 * não veio do envio. Envio pedido à mão não é refeito pelo sync.
 * @param {any} error @param {'morning'} report @param {boolean} retried
 */
function _emailFailureLine(error, report, retried) {
  if (error?.emailFailureCode === undefined) return undefined;
  const text = _alertText(retried ? 'emailFailed.retried' : 'emailFailed.manual', {
    report: _alertText('missedReports.' + report),
    code: error.emailFailureCode || _alertText('unknownError'),
  });
  return `• ${text}`;
}

// PTAX mais recente para converter os saldos de agora (série, Contas e e-mail
// usam a mesma). O fechamento do mês anterior vem do histórico já persistido.
function _ptaxAtual(ctx) {
  return require('../actual/indicadores.js').dolarPtax({ document: ctx.indicadores || undefined })?.value ?? null;
}

/** @param {'monthly'|'big4'|'spending'|'budget'|'weekly'|'annual'} report */
function _scheduledEmail(ctx, report) {
  const imported = ctx.bankSync?.importCompleted;
  if (ANY_EMAIL_FLAG || imported === undefined || !config.email.smtpHost || !wantsChannel(report, 'email')) return null;
  return dueReportPeriod(report, ctx.periodicEmailTickAt, { importFailed: !imported });
}

async function _sendExecutiveEmail(ctx, reportMonthStr, period) {
  const { sendExecutiveReport } = require('../email');
  const [year, month] = reportMonthStr.split('-').map(Number);
  const snapshots = period
    ? await _reportSnapshots(ctx.budgetContext?.snapshots, [reportMonthStr])
    : ctx.budgetContext?.snapshots;
  const reportData = fetchExecutiveReportData(year, month, {
    investmentAccountName: aporteAccountNames().investmentName,
    savingsAccountName: aporteAccountNames().savingsName,
    budgetSnapshot: snapshots?.get(reportMonthStr) || null,
    asOfDate: period ? dates.abDateInt(dates.parseIso(dates.addDays(period, 1))) : null,
  });
  const indicators = require('../actual/indicadores.js');
  reportData.mercado = period ? indicators.readIndicatorsAsOf(year, month) : indicators.readIndicators();
  const through = period ? dates.parseIso(period) : undefined;
  const extras = through ? await fetchMonthlyReportExtras({
    ...big4Cfg(), year, month, through,
    investmentTarget: config.actualBudget.investmentTarget,
    savingsTarget: config.actualBudget.savingsTarget,
    reserveTargetMonths: config.actualBudget.reserveTargetMonths,
    budgetContextByMonth: snapshots,
  }).catch(e => {
    warn(`⚠️  Contexto do Executivo mensal indisponível: ${errMsg(e)}`);
    return null;
  }) : ctx.monthlyExtras;
  if (extras) {
    _attachMonthlyExtras(reportData, extras);
    reportData.goalProgress = extras.goalProgress;
    reportData.savingsGoalProgress = extras.savingsGoalProgress;
  }
  try {
    const ptax = through ? indicators.dolarPtax({ document: reportData.mercado })?.value
      : _ptaxAtual(ctx);
    reportData.netWorth = buildClosedNetWorthSnapshot(ctx.netWorthHistory, reportMonthStr, ptax);
  } catch (e) {
    warn(`⚠️  Patrimônio do Executivo indisponível: ${errMsg(e)}`);
    reportData.netWorth = null;
  }
  reportData.reading = await _executiveReading(ctx, reportData);
  if (DRY_RUN) {
    log('📧 [dry-run] Relatório executivo não enviado.');
    return;
  }
  await sendExecutiveReport(config.email, reportData, emailLocaleContext());
  if (period) markReportPeriodSent('monthly', period);
  _emailSent(ctx, 'monthly');
  _recordReportEmail('monthly', { date: reportMonthStr, pillars: reportData.big4 });
}

/** @param {string} period último dia do ano fechado */
async function sendAnnualReviewEmail(period) {
  const { fetchAnnualSummary } = require('../actual/resumo-anual.js');
  const { buildAnnualReviewDocument, generateAnnualReviewReading } = require('../email/annual-review.js');
  const { send } = require('../email/transport.js');
  const context = emailLocaleContext();
  const summary = await fetchAnnualSummary(Number(period.slice(0, 4)), { includeWorkTrips: true });
  const reading = llmConfigured(config.llm) ? await generateAnnualReviewReading(summary, context) : null;
  const document = buildAnnualReviewDocument(summary, undefined, { context, reading, publicUrl: config.email.publicUrl });
  await send(config.email, document);
  _recordReportEmail('annual', { date: period, href: `/relatorios?month=${period.slice(0, 7)}` });
}

async function doExecutiveReport(ctx) {
  if (MORNING_ONLY) return;

  const monthly = _scheduledEmail(ctx, 'monthly');
  if (monthly || (FORCE_MONTHLY && config.email.smtpHost && wantsChannel('monthly', 'email'))) {
    try { await _sendExecutiveEmail(ctx, monthly?.slice(0, 7) || _lastClosedMonth(), monthly); }
    catch (e) { warn(`⚠️  E-mail Executivo mensal falhou: ${errMsg(e)}`); }
  }

  const big4 = _scheduledEmail(ctx, 'big4');
  if (big4) {
    try {
      await sendBig4ReportEmail(ctx.budgetContext?.snapshots || null, big4.slice(0, 7), dates.parseIso(big4));
      if (!DRY_RUN) markReportPeriodSent('big4', big4);
    } catch (e) { warn(`⚠️  Email do relatório Plano Consciente falhou: ${errMsg(e)}`); }
  }

  const spending = _scheduledEmail(ctx, 'spending');
  if (spending) {
    try {
      await sendMonthlySpendingReportEmail(ctx.budgetContext?.snapshots || null, spending.slice(0, 7));
      if (!DRY_RUN) markReportPeriodSent('spending', spending);
    } catch (e) { warn(`⚠️  Email do relatório de despesas mensais falhou: ${errMsg(e)}`); }
  }

  const annual = _scheduledEmail(ctx, 'annual');
  if (annual && !DRY_RUN) {
    try {
      await sendAnnualReviewEmail(annual);
      markReportPeriodSent('annual', annual);
    } catch (e) { warn(`⚠️  E-mail da Revisão anual falhou: ${errMsg(e)}`); }
  }

  const budget = _scheduledEmail(ctx, 'budget');
  if (budget || (FORCE_BUDGET && config.email.smtpHost && wantsChannel('budget', 'email'))) {
    try {
      const { sendBudgetForecastReport } = require('../email');
      // A mesma leitura da página Projeção. Sem o contexto o e-mail ainda sai,
      // com o financiamento explicitamente indisponível — nunca com
      // zero_budgets no lugar do plano de gasto.
      const { data } = await fetchForecastWithContext(
        e => warn(`⚠️  Contexto Envelope do email de forecast indisponível: ${errMsg(e)}`));
      if (!DRY_RUN) {
        await sendBudgetForecastReport(config.email, data, emailLocaleContext());
        if (budget) markReportPeriodSent('budget', budget);
        _emailSent(ctx, 'budget');
        _recordReportEmail('budget');
      } else {
        log('📧 [dry-run] Relatório de orçamento/forecast não enviado.');
      }
    } catch (e) { warn(`⚠️  Email do forecast de orçamento falhou: ${errMsg(e)}`); }
  }
}

async function doWeeklyReview(ctx) {
  if (MORNING_ONLY) return;

  // O Big-4 embutido nos dois e-mails lê o MESMO snapshot canônico que a web usa
  // no mesmo dia. Sem ele, em Envelope o relatório mensal cai no caminho de
  // snapshot ausente e os dois e-mails divergem da tela sem nada acusando.
  const budgetSnapshot = ctx?.budgetContext?.snapshots?.get?.(dates.monthKey()) || null;

  if (dailyReportDue() && config.email.smtpHost && wantsChannel('daily', 'email')) {
    try {
      const { sendDailyReport } = require('../email');
      const dailyData = fetchDailyReportData(todayStr(), big4Cfg(), { budgetSnapshot });
      dailyData.dataNotice = { pluggyStale: Boolean(ctx?.pluggyStale), late: isReportLate('night') };
      dailyData.importIntegrity = ctx?.importIntegrity || { status: 'unavailable' };
      // Indicadores do mercado: lê o store do tick (a fase `indicadores` roda
      // antes de `weeklyReview`). Sem store, o bloco some do e-mail.
      dailyData.mercado = require('../actual/indicadores.js').readIndicators();
      if (ctx?.importIntegrityExternal?.status === 'divergent') dailyData.importIntegrity = ctx.importIntegrityExternal;
      else if (ctx?.importIntegrityExternal?.status === 'unavailable' && dailyData.importIntegrity.status === 'ok') dailyData.importIntegrity = ctx.importIntegrityExternal;
      if (!DRY_RUN) {
        await sendDailyReport(config.email, dailyData, emailLocaleContext());
        _emailSent(ctx, 'daily');
        _recordReportEmail('daily', { date: dailyData.date });
        if (!FORCE_DAILY) markDailyEmailSent();
      } else {
        log('📧 [dry-run] Resumo diário não enviado.');
      }
    } catch (e) { warn(`⚠️  Email do resumo diário falhou: ${errMsg(e)}`); }
  }

  const weekly = _scheduledEmail(ctx, 'weekly');
  if (weekly || (FORCE_WEEKLY && config.email.smtpHost && wantsChannel('weekly', 'email'))) {
    try {
      const { sendWeeklyReport } = require('../email');
      const close = weekly || closedReportPeriod('weekly', dates.isoDateBRT());
      const month = close.slice(0, 7);
      const snapshots = await _reportSnapshots(ctx.budgetContext?.snapshots, [month]);
      const weeklyData = fetchWeeklyReportData(dates.addDays(close, 1), big4Cfg(), {
        budgetSnapshot: snapshots?.get(month) || null,
      });
      weeklyData.dataNotice = { pluggyStale: ctx.bankSync?.importCompleted === false };
      weeklyData.reading = await _weeklyReading(ctx, weeklyData);
      if (!DRY_RUN) {
        await sendWeeklyReport(config.email, weeklyData, emailLocaleContext());
        if (weekly) markReportPeriodSent('weekly', weekly);
        _emailSent(ctx, 'weekly');
        _recordReportEmail('weekly', {
          date: close, href: `/transacoes?de=${weeklyData.startDate}&ate=${close}`,
        });
      } else {
        log('📧 [dry-run] Resumo semanal não enviado.');
      }
    } catch (e) { warn(`⚠️  Email do resumo semanal falhou: ${errMsg(e)}`); }
  }
}

/**
 * Leitura do mês do LLM para o Executivo, ou `null`. Falha aqui nunca segura o e-mail.
 * @param {any} ctx  null no retroativo, que roda fora do tick
 * @param {any} reportData @returns {Promise<string|null>}
 */
async function _executiveReading(ctx, reportData) {
  if (!llmConfigured(config.llm)) return null;
  const context = createLocaleContext(config.localization.locale);
  log('\n🤖 Gerando leitura do mês...');
  const { executiveReadingFacts } = require('../email');
  const result = await generateReading('monthly', executiveReadingFacts(reportData, undefined, context), context);
  _addLlmTokens(ctx, result);
  if (result.reading) log(`📝 Leitura do mês: ${result.reading}`);
  return result.reading;
}

/** Tokens de uma leitura somam na métrica do tick (`METRIC:llm_tokens_*`).
 * @param {any} ctx @param {{tokensIn: number, tokensOut: number}} result */
function _addLlmTokens(ctx, result) {
  if (!ctx) return;
  ctx.tokensIn = (ctx.tokensIn || 0) + result.tokensIn;
  ctx.tokensOut = (ctx.tokensOut || 0) + result.tokensOut;
}

/**
 * Leitura da semana do LLM, ou `null`. Falha aqui nunca segura o e-mail.
 * @param {any} ctx @param {any} weeklyData @returns {Promise<string|null>}
 */
async function _weeklyReading(ctx, weeklyData) {
  if (!llmConfigured(config.llm)) return null;
  const context = createLocaleContext(config.localization.locale);
  try {
    weeklyData.outliers = fetchOutliers(dates.parseIso(dates.addDays(weeklyData.endDate, -1)), { days: 7 }).items;
  } catch (e) {
    warn(`⚠️  Compras fora do padrão indisponíveis para a leitura da semana: ${errMsg(e)}`);
  }
  weeklyData.dailyBudget = ctx?.dailyBudget ?? null;
  weeklyData.overdueSchedules = ctx?.overdueSchedules ?? [];
  weeklyData.nextIncome = nextIncomeSchedule(ctx?.monthSchedules ?? []);
  log('\n🤖 Gerando leitura da semana...');
  const { weeklyReadingFacts } = require('../email');
  const result = await generateReading('weekly', weeklyReadingFacts(weeklyData, context), context);
  _addLlmTokens(ctx, result);
  if (result.reading) log(`📝 Leitura da semana: ${result.reading}`);
  return result.reading;
}

/**
 * Fingerprint do sync: `hasChanged` (algo mudou desde o último tick) e o par
 * anterior/atual que a checagem de falha do bank sync compara.
 * @param {any} ctx
 */
async function doSyncFingerprint(ctx) {
  const currentBudgetSnapshot = ctx.budgetContext?.snapshots?.get?.(
    ctx.budgetMonth?.month || dates.monthKey(),
  ) || null;
  const currFingerprint = buildSyncFingerprint(
    ctx.onBudgetBalances, ctx.offBudgetBalances,
    ctx.daySummary, ctx.scheduleInfo, ctx.abFailed,
    [...ctx.negativeAccounts, ...ctx.overdraftAccounts, ...ctx.creditCardAccounts, ...ctx.loanAccounts],
    ctx.monthlyExtras, ctx.overdueSchedules,
    ctx.pluggyFailed,
    {
      mode: ctx.budgetContext?.mode || null,
      snapshot: currentBudgetSnapshot,
      dailyBudget: ctx.dailyBudget,
    },
  );
  const prevFingerprint   = loadState().fingerprint ?? null;
  ctx.prevFingerprint     = prevFingerprint;
  ctx.currFingerprint     = currFingerprint;
  const fpDiff            = !prevFingerprint ? 'sem fingerprint anterior' : _fingerprintDiff(prevFingerprint, currFingerprint);
  ctx.hasChanged          = FORCE || !!fpDiff;

  if (ctx.hasChanged) {
    const reason = FORCE ? 'FORCE' : `fingerprint: ${fpDiff}`;
    log(`🔍 hasChanged — motivo: ${reason}`);
  }

  if (!DRY_RUN) saveState({ fingerprint: currFingerprint, netWorthHistory: ctx.netWorthHistory });
}

// ─── SAÍDA ESTRUTURADA (stdout) ──────────────────────────────────────────────

/** @param {SyncCtx|undefined} ctx @param {string} id — chave de `notify.*` */
function _emailSent(ctx, id) {
  if (ctx) (ctx.emailsSent ??= []).push(id);
}

/**
 * E-mails pedidos por `--force-*-email` que não saíram, com o motivo. O bloco
 * de cada e-mail registra o erro e segue; sem esta conta o run saía com 0 e o
 * gatilho do daemon dizia "ok" para um e-mail que não foi enviado.
 * @param {SyncCtx} ctx @returns {string[]}
 */
function _requestedEmailsMissing(ctx) {
  if (DRY_RUN) return [];
  return REQUESTED_EMAILS
    .filter(id => !(ctx.emailsSent ?? []).includes(id))
    .map(id => {
      if (!config.email.smtpHost) return `${id} (SMTP não configurado)`;
      if (!wantsChannel(id, 'email')) return `${id} (notify.${id} não inclui e-mail)`;
      return `${id} (falha no envio — ver aviso acima)`;
    });
}

function doStructuredOutput(ctx) {
  const totalAccounts = config.actualBudget.accounts.length;
  const failedPct = totalAccounts > 0 ? ctx.abFailed.length / totalAccounts : 0;
  const missingEmails = _requestedEmailsMissing(ctx);
  if (missingEmails.length) {
    warn(`⚠️  E-mail pedido não enviado: ${missingEmails.join(', ')}`);
    out('STATUS:FAIL:email-nao-enviado');
    process.exitCode = 1;
  } else {
    out(failedPct >= 0.5 ? 'STATUS:DEGRADED' : 'STATUS:OK');
  }
  if (ctx.warnings.length > 0) {
    const phases = [...new Set(ctx.warnings.map(w => w.phase))].join(',');
    out(`WARN:${ctx.warnings.length}:phases=${phases}`);
  }
  const abFailedStr = ctx.abFailed.length ? ctx.abFailed.map(f => f.name).join(', ') : null;
  if (abFailedStr) out('AB_FAIL:' + abFailedStr);
  for (const name of ctx.staleAccounts)
    out(`STALE_ACCOUNT:${name}`);
  for (const d of ctx.staleDebts ?? [])
    out(`STALE_DEBT:${d.rotulo}:${d.lastEntryDate ?? 'nenhum'}`);
  for (const acct of ctx.negativeAccounts)
    out(`BALANCE_NEGATIVE:${acct.name}:${formatAmount(acct.balance, accountCurrency(acct.name))}`);
  for (const acct of overdraftInUseAccounts(ctx.overdraftAccounts)) {
    const bal = formatAmount(acct.balance, accountCurrency(acct.name));
    const pct = acct.pct !== null ? `:${Math.round(acct.pct * 100)}%/${formatAmount(acct.limit)}` : '';
    out(`OVERDRAFT:${acct.name}:${bal}${pct}`);
  }
  for (const acct of ctx.creditCardAccounts)
    out(`CREDIT_CARD:${acct.name}:${formatAmount(acct.balance, accountCurrency(acct.name))}`);
  for (const acct of ctx.loanAccounts)
    out(`LOAN:${acct.name}:${formatAmount(acct.balance, accountCurrency(acct.name))}`);
  if (ctx.scheduleInfo) {
    for (const s of ctx.scheduleInfo.schedules.filter(s => !s.paid)) {
      const tag = s.amount < 0 ? 'SCHEDULE_DUE' : 'SCHEDULE_INCOME';
      out(`${tag}:${s.name}:${formatAmount(Math.abs(s.amount))}`);
    }
  }
  for (const s of ctx.overdueSchedules)
    out(`OVERDUE_SCHEDULE:${s.name}:${formatAmount(Math.abs(s.amount))}:${s.daysLate}d_atraso`);
  if (ctx.daySummary && ctx.daySummary.txnCount > 0) {
    const parts = [];
    if (ctx.daySummary.totalIncome) parts.push(`entradas ${formatAmount(ctx.daySummary.totalIncome)}`);
    if (ctx.daySummary.totalSpent)  parts.push(`saídas ${formatAmount(ctx.daySummary.totalSpent)}`);
    out(`DAY_TOTAL:${ctx.daySummary.txnCount} transações — ${parts.join(', ')}`);
    for (const { cat, amount } of ctx.daySummary.byCategory)
      out(`DAY_CAT:${cat}:${formatAmount(amount)}`);
  }
  if (ctx.uncategorizedSuggestions)
    for (const s of ctx.uncategorizedSuggestions)
      out(`UNCATEGORIZED:${s.description} → ${s.categoryName}`);
  if (ctx.categorizedApplied && ctx.categorizedApplied.applied.length > 0)
    out(`CATEGORIZED:${ctx.categorizedApplied.applied.length}${ctx.categorizedApplied.dryRun ? ':dry-run' : ''}`);
  for (const a of ctx.atypicalTxns)
    out(`ATYPICAL:${a.category}:${formatAmount(Math.abs(a.amount))} (média ${formatAmount(Math.abs(a.avg))})`);
  if (ctx.savingsRate !== null) out(`SAVINGS_RATE:${ctx.savingsRate}%`);
  if (ctx.dailyBudget?.mode === 'envelope' && ctx.dailyBudget.available !== true)
    out(`DAILY_BUDGET_UNAVAILABLE:${ctx.dailyBudget.reason}`);
  else if (typeof ctx.dailyBudget?.perDay === 'number')
    out(`DAILY_BUDGET:${formatAmount(ctx.dailyBudget.perDay)}/dia por ${ctx.dailyBudget.daysRemaining}d`);
  else if (typeof ctx.dailyBudget?.available === 'number')
    out(`DAILY_BUDGET_SHORT:${formatAmount(ctx.dailyBudget.available)} até ${ctx.dailyBudget.until}`);
  for (const d of ctx.debtTimeline)
    out(`DEBT_TIMELINE:${d.name}:${formatAmount(d.monthlyAmount)}:${d.occurrencesLeft}x:${formatAmount(d.totalRemaining)}:${d.endDate}`);
  for (const p of ctx.cashFlowPivots)
    out(`CASH_FLOW_PIVOT:${p.name}:${p.monthsUntilEnd}m:+${formatAmount(p.monthlyAmount)}/mês`);
  if (ctx.incomeTarget)
    out(`INCOME_TARGET:${formatAmount(ctx.incomeTarget.target)}:realized:${formatAmount(ctx.incomeTarget.realized)}:gap:${formatAmount(ctx.incomeTarget.gap)}`);
  const gfOverflow = ctx.monthlyExtras?.big4?.guiltFree?.overflow;
  if (gfOverflow > 0) out(`GUILT_FREE_OVERFLOW:${formatAmount(gfOverflow)}:disponivel_para_investir`);
}

const OPEN_FINANCE_LABEL = 'Open Finance';

/**
 * O que a extração conferiu, para a queda, ou `undefined` quando ela nada
 * conferiu (credenciais ausentes, nenhum item, /auth com erro de cliente): a
 * origem fica de fora e mantém o estado anterior. Falha de API em /auth (5xx,
 * timeout, rede) soma a falha "Open Finance" sem apagar as das conexões.
 * Extração que percorreu os itens traz `failures` (rótulo "Banco MM/AAAA", sem
 * UUID, com o itemId como chave) e só recupera as conexões em `checked`; as que
 * deixaram de existir em `known` saem do estado.
 * @param {{failures?:Array<{key:string, bank:string, month:string}>, checked?:string[],
 *   known?:string[], apiOutage?:boolean}} result
 * @returns {import('./pluggy-outage.js').PartialObservation|undefined}
 */
function _openFinanceObservation(result) {
  if (!Array.isArray(result.failures)) {
    if (!result.apiOutage) return undefined;
    return { failures: [{ key: OPEN_FINANCE_LABEL, label: OPEN_FINANCE_LABEL }], checked: [] };
  }
  return {
    failures: result.failures.map(({ key, bank, month }) => {
      const [year, mm] = month.split('-');
      return { key, label: `${bank} ${mm}/${year}` };
    }),
    checked: [OPEN_FINANCE_LABEL, ...(result.checked ?? [])],
    known: [OPEN_FINANCE_LABEL, ...(result.known ?? [])],
  };
}

async function doOpenFinanceExtract(ctx) {
  if (SKIP_SYNC || DRY_RUN) return;

  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return;

  const { runOpenFinanceExtract } = require('../pluggy/extract.js');
  const items = _distinctPluggyItems(resolvePluggyItems({ currentItems: ctx.pluggyItems }));

  const months = openFinanceMonthsToExtract(loadState(), new Date());

  if (months.length === 0) {
    log('  ℹ️  Open Finance: nenhum mês fechado disponível na janela de 90 dias.');
    return;
  }

  log('\n📂 Open Finance Extract...');
  try {
    const result = await runOpenFinanceExtract(items, months, { force: FORCE });
    saveState({ lastOpenFinanceExtract: dates.monthKey() });
    const observation = _openFinanceObservation(result);
    if (observation) ctx.openFinanceFailures = observation;
  } catch (e) {
    warn(`⚠️  Open Finance Extract falhou: ${errMsg(e)}`);
  }
}

// ─── PHASE RUNNER ────────────────────────────────────────────────────────────

/** @type {Phase[]} */
const PHASES = [
  { name: 'feriados',        fn: doFeriados,        requires: [],                                        provides: [] },
  { name: 'bancosBcb',       fn: doBancosBcb,       requires: [],                                        provides: [] },
  { name: 'bankSync',        fn: doBankSync,        requires: [],                                        provides: ['bankSync', 'pluggyItems', 'pluggyFailed', 'abFailed', 'newTransactions', 'missedReports'] },
  { name: 'selfTransferLink', fn: doSelfTransferLink, requires: ['newTransactions'],                     provides: ['selfTransfersLinked'] },
  { name: 'webPushNewTxns',  fn: doWebPushNewTxns,  requires: ['newTransactions', 'selfTransfersLinked'], provides: [] },
  { name: 'historicoOrcamento', fn: doHistoricoOrcamento, requires: [],                                  provides: [] },
  { name: 'accountConfigCheck', fn: doAccountConfigCheck, requires: [],                                  provides: ['accountConfig'] },
  { name: 'balanceCheck',    fn: doBalanceCheck,    requires: [],                                        provides: ['balanceDrift', 'financialProfiles'] },
  { name: 'importIntegrityCheck', fn: doImportIntegrityCheck, requires: [],                         provides: ['importIntegrity'] },
  { name: 'consentHealthCheck', fn: doConsentHealthCheck, requires: [],                                  provides: ['consentHealth'] },
  { name: 'billsCheck',      fn: doBillsCheck,      requires: [],                                        provides: ['bills', 'revolvingCards', 'closedBillCards'] },
  { name: 'installmentsCheck', fn: doInstallmentsCheck, requires: [],                                 provides: [] },
  { name: 'loansCheck',      fn: doLoansCheck,      requires: [],                                        provides: ['loans'] },
  { name: 'debtCorrections', fn: doDebtCorrections,    requires: [],                                        provides: ['debtCorrections'] },
  { name: 'debtPaymentSplits', fn: doDebtPaymentSplits, requires: [],                                      provides: [] },
  { name: 'investmentsCheck', fn: doInvestmentsCheck, requires: [],                                      provides: ['investmentsView'] },
  { name: 'identityCheck',   fn: doIdentityCheck,   requires: [],                                        provides: ['identityCandidates'] },
  { name: 'accountSnapshot', fn: doAccountSnapshot, requires: [],                                        provides: ['balances', 'balancesRead', 'onBudgetIds', 'reportAccounts', 'onBudgetBalances', 'offBudgetBalances'] },
  { name: 'staleCheck',      fn: doStaleCheck,      requires: ['reportAccounts'],                        provides: ['staleAccounts'] },
  { name: 'staleDebtCheck',  fn: doStaleDebtCheck,  requires: [],                                        provides: ['staleDebts'] },
  { name: 'payslipCreditCheck', fn: doPayslipCreditCheck, requires: [],                                  provides: ['payslipCredits'] },
  { name: 'scheduleCheck',   fn: doScheduleCheck,   requires: ['reportAccounts'],                        provides: ['isFirstRunToday', 'scheduleInfo', 'overdueSchedules'] },
  { name: 'daySummary',      fn: doDaySummary,      requires: ['reportAccounts'],                        provides: ['daySummary', 'uncategorizedSuggestions', 'categorizedApplied', 'atypicalTxns', 'categorizationRate'] },
  { name: 'budgetContext',      fn: doBudgetContext,      requires: [],                    provides: ['budgetContext'] },
  { name: 'indicadores',     fn: doIndicadores,     requires: [],                                        provides: ['macroAlerts', 'indicadores'] },
  { name: 'monthlyReport',   fn: doMonthlyReport,   requires: ['onBudgetBalances', 'offBudgetBalances', 'balancesRead', 'financialProfiles', 'budgetContext'], provides: ['monthlyExtras', 'netWorthHistory', 'weeklyReport', 'overdraftAccounts', 'creditCardAccounts', 'loanAccounts', 'negativeAccounts'] },
  { name: 'dailyBudget',        fn: doDailyBudget,        requires: ['onBudgetBalances', 'budgetContext'],  provides: ['budgetMonth', 'monthSchedules', 'dailyBudget', 'overBudget'] },
  { name: 'predictiveAlerts',   fn: doPredictiveAlerts,   requires: ['budgetMonth'],        provides: ['predictiveAlerts'] },
  { name: 'savingsRate',        fn: doSavingsRate,        requires: ['onBudgetBalances'],   provides: ['savingsRate'] },
  { name: 'forwardLooking',  fn: doForwardLooking,  requires: ['budgetMonth', 'monthlyExtras'],          provides: ['debtTimeline', 'cashFlowPivots', 'incomeTarget', 'incomeBreakdown'] },
  { name: 'morningBriefing', fn: doMorningBriefing, requires: ['scheduleInfo', 'overdueSchedules', 'dailyBudget', 'overdraftAccounts', 'creditCardAccounts', 'predictiveAlerts', 'overBudget', 'closedBillCards'], provides: [] },
  { name: 'executiveReport', fn: doExecutiveReport, requires: ['monthlyExtras', 'netWorthHistory'], provides: [] },
  { name: 'dailyImportReconcile', fn: doDailyImportReconcile, requires: ['bankSync'],                  provides: ['importIntegrityExternal'] },
  { name: 'capturaSemPar',   fn: doCapturaSemPar,   requires: ['bankSync'],                           provides: ['capturaSemPar'] },
  { name: 'meliProposals',  fn: doMeliProposals,   requires: ['bankSync'],                           provides: [] },
  { name: 'amazonProposals', fn: doAmazonProposals, requires: ['bankSync'],                          provides: [] },
  { name: 'forecastSnapshot', fn: doForecastSnapshot, requires: ['bankSync'],                           provides: [] },
  { name: 'fechamentoMes',  fn: doFechamentoMes,  requires: ['bankSync'],                           provides: [] },
  { name: 'automacaoTraceClose', fn: doAutomacaoTraceClose, requires: [],                               provides: [] },
  { name: 'weeklyReview',    fn: doWeeklyReview,    requires: [],                                        provides: [] },
  { name: 'syncFingerprint',      fn: doSyncFingerprint,      requires: ['scheduleInfo', 'daySummary', 'onBudgetBalances', 'offBudgetBalances'], provides: ['hasChanged', 'currFingerprint'] },
  { name: 'openFinanceExtract',   fn: doOpenFinanceExtract,   requires: [],                                provides: [] },
];

// Tick leve (horário, `DAEMON_LIGHT_SYNC_WINDOWS`). Reusa as MESMAS funções de
// fase do tick completo em selfTransferLink/webPushNewTxns — o único caminho
// próprio é o bank sync, que aqui não passa pela Pluggy nem carimba estado.
// A ordem importa pelo mesmo motivo de sempre: o push refiltra os ids porque
// selfTransferLink pode ter apagado a duplicata que o bank sync importou.
const LIGHT_PHASES = [
  { name: 'lightBankSync',    fn: doLightBankSync,    requires: [],                                        provides: ['abFailed', 'newTransactions'] },
  { name: 'selfTransferLink', fn: doSelfTransferLink, requires: ['newTransactions'],                       provides: ['selfTransfersLinked'] },
  { name: 'webPushNewTxns',   fn: doWebPushNewTxns,   requires: ['newTransactions', 'selfTransfersLinked'], provides: [] },
  { name: 'historicoOrcamento', fn: doHistoricoOrcamento, requires: [],                                    provides: [] },
  { name: 'automacaoTraceClose', fn: doAutomacaoTraceClose, requires: [],                               provides: [] },
];

/**
 * Runs phases sequentially, validating deps, timing each, and catching crashes.
 * @param {Phase[]} phases
 * @param {SyncCtx} ctx
 * @param {Record<string, string>} phaseTimes
 */
async function runPhases(phases, ctx, phaseTimes) {
  const recordWarn = (phase, msg) => {
    ctx.warnings.push({ phase, msg });
    warn(`⚠️  [${phase}] ${msg}`);
  };
  for (const phase of phases) {
    let skip = false;
    for (const req of phase.requires) {
      if (!(req in ctx)) {
        recordWarn(phase.name, `dependência "${req}" ausente — fase ignorada`);
        skip = true;
        break;
      }
    }
    if (skip) {
      phaseTimes[phase.name] = '0.0';
      continue;
    }
    const t0 = Date.now();
    try { await phase.fn(ctx); }
    catch (e) {
      if (/** @type {any} */ (e)?.criticalPluggy === true) throw e;
      recordWarn(phase.name, `crash: ${errMsg(e)}`);
    }
    phaseTimes[phase.name] = ((Date.now() - t0) / 1000).toFixed(1);
  }
}

/** Falha de conta que não é Pluggy (SimpleFIN etc.): imediata, reenvia quando a lista muda. */
async function _notifyBankFailures(ctx, context, ts) {
  const failures = ctx.abFailed.filter(f => !f.pluggy);
  const names = failures.map(f => f.name).sort();
  const previous = loadState().bankSyncAlertedNames ?? [];
  if (JSON.stringify(names) === JSON.stringify(previous)) return;
  if (failures.length > 0) {
    const lines = _localizedFailureLines(failures, context);
    await _sendLocalizedAlert('bankSync.title', 'bankSync.body', { count: failures.length, lines: lines.join('\n'), ts });
  }
  saveState({ bankSyncAlertedNames: names });
}

/**
 * Falhas da Pluggy deste ciclo, por origem. Origem não conferida (sync que não
 * rodou, importação interrompida, sem extração Open Finance) fica de fora e não
 * conta como recuperada; sync seletivo e importação só recuperam o que conferiram.
 * @returns {{observed:import('./pluggy-outage.js').OutageObservation, errors:Map<string,string>}}
 */
function _pluggyOutageObservation(ctx) {
  const errors = new Map();
  const observed = {};
  const { accounts, checkedAccountNames, pluggyAccountNames } = ctx.bankSync ?? {};
  const pluggyFailures = ctx.abFailed.filter(f => f.pluggy);
  const inventoryRead = Array.isArray(pluggyAccountNames);
  if (inventoryRead || Object.keys(accounts ?? {}).length > 0 || pluggyFailures.length > 0) {
    observed.accounts = {
      failures: pluggyFailures.map(f => {
        errors.set(f.name, f.error || '');
        return { key: f.name, label: f.name };
      }),
      checked: checkedAccountNames ?? [],
      known: pluggyAccountNames,
    };
  }
  if (ctx.openFinanceFailures) observed.openFinance = ctx.openFinanceFailures;
  return { observed, errors };
}

/** Uma queda, um aviso: ver orchestration/pluggy-outage.js. */
async function _notifyPluggyOutage(ctx, context, ts) {
  const now = new Date();
  const previous = loadState().pluggyOutage ?? null;
  const { observed, errors } = _pluggyOutageObservation(ctx);
  const result = evaluateOutage({ previous, observed, now });
  if (result.action === 'alert') {
    const lines = result.connections.map(name => errors.get(name) ? `• ${name} — ${errors.get(name)}` : `• ${name}`);
    await _sendLocalizedAlert('pluggyOutage.title', 'pluggyOutage.body', {
      count: lines.length, lines: lines.join('\n'),
      since: context.fmt.fmtDayMonth(dates.isoDate(new Date(result.outage.startedAt))), ts,
    });
  } else if (result.action === 'recovered') {
    await _sendLocalizedAlert('pluggyRecovered.title', 'pluggyRecovered.body', {
      duration: formatOutageDuration(result.durationMs), ts,
    });
  }
  saveState({ pluggyOutage: result.outage });
}

async function doErrorNotifications(ctx) {
  if (DRY_RUN) return;
  if (config.pluggy.clientId && config.pluggy.clientSecret) _recordPluggySecretFailure();
  if (NO_NOTIFY) return;
  if (!config.pushover.user && !config.pushover.token && !config.email.smtpHost) return;

  const context = _alertContext();
  const ts   = _alertTimestamp(context);

  await _notifyBankFailures(ctx, context, ts);
  await _notifyConsentAuth(ctx, ts);
  await _notifyPluggySecret(ts);
  await _notifyPluggyOutage(ctx, context, ts);

  if (ctx.warnings.length > 0) {
    const lines = ctx.warnings.map(w => w.line ?? `• [${w.phase}] ${w.msg}`);
    await _sendLocalizedAlert('internal.title', 'internal.body', { count: ctx.warnings.length, lines: lines.join('\n'), ts });
  }

  // Relatórios que não saíram em dias já encerrados. Durante uma queda de rede o
  // alerta de erro também não sai (mesma rede), então o aviso só chega aqui, na
  // volta — sem ele a falha fica invisível, como no apagão de 03–04/08.
  const missed = ctx.missedReports ?? [];
  if (shouldNotifyMissedReports(missed)) {
    const lines = _localizedMissedReportLines(missed, context);
    await _sendLocalizedAlert('missedReports.title', 'missedReports.body', { count: missed.length, lines: lines.join('\n'), ts });
    markMissedReportsNotified(missed);
  }
}

function _deepLink(path) {
  return config.frontend.publicUrl ? `${config.frontend.publicUrl}${path}` : undefined;
}

/** Contagem do ícone: linhas críticas do sino sobre os fatos de `/api/alertas`.
 * Sem os fatos (leitura falhou), `undefined` deixa o ícone como está em vez de
 * afirmar um número que não foi conferido.
 * @returns {Promise<number|undefined>} */
async function _bellCriticalCount() {
  try {
    const { _buildAlertasData } = require('../daemon/pagedata.js');
    return alertBadgeCount(await _buildAlertasData());
  } catch (e) {
    warn(`⚠️  badge do ícone: fatos do sino indisponíveis: ${errMsg(e)}`);
    return undefined;
  }
}

// Push acionável: agendamentos atrasados, cheque especial crítico, rotativo
// (fatura vencida não paga), saldo negativo real, transação atípica, dívida
// desatualizada. **Um push por TIPO**, cada um listando seus itens: tags
// distintas por tipo são o que faz o iOS empilhar separado em vez de colapsar
// tudo numa notificação.
//
// Gate POR TIPO (alertFingerprint) — reenvia só o tipo cujo conjunto mudou para
// um estado novo, não a cada sync com o mesmo alerta persistente.
//
// Vai por Web Push quando o PWA está configurado. É a única notificação cujo
// valor inteiro é levar você PARA DENTRO do app — ela já roteia por tipo de
// alerta — e no iOS o link do Pushover não abre o app instalado, joga no Safari,
// em outro pote de cookies. O push do PWA abre o app autenticado, porque a
// notificação pertence ao service worker dele.
//
// O preço, assumido: o Web Push no iOS não expõe prioridade nem som, então o
// `siren` que separava este alerta de uma notificação comum se perde. Sem Web
// Push configurado (ou sem aparelho alcançável), cai no Pushover AGREGADO como
// antes — quem não ativou o PWA não pode simplesmente parar de receber alerta de
// conta atrasada.
async function _sendAlertNotification(ctx) {
  // Antes do gate por fingerprint: o alerta some sem gerar push, e a ausência
  // numa fonte conferida é o que resolve a ocorrência no histórico.
  _reconcileAlertHistory(ctx);
  const prevAlertFp  = loadState().alertFingerprint ?? null;
  const currAlertFp  = buildAlertFingerprint(ctx);
  const { billOverdraftEpisodeKey } = require('../lib/alert-types.js');
  // Mantém as chaves entregues enquanto o mês do pagamento ainda é consultado.
  const billMonths = billOverdraftMonths(new Date());
  const deliveredBills = new Set((prevAlertFp?.billPaidOverdraft ?? []).filter(key => billMonths.includes(key.slice(0, 7))));
  currAlertFp.billPaidOverdraft = [...new Set([...deliveredBills, ...currAlertFp.billPaidOverdraft])].sort();
  ctx = { ...ctx, billPaidOverdraft: (ctx.billPaidOverdraft ?? [])
    .filter(payment => !deliveredBills.has(billOverdraftEpisodeKey(payment))) };
  const changedTypes = alertTypesChanged(prevAlertFp, currAlertFp);
  if (changedTypes.length === 0) {
    // Também persiste tipos que desapareceram, para reaparecimento realertar.
    saveState({ alertFingerprint: currAlertFp });
    return;
  }

  // Só os tipos que mudaram; cada chave do fingerprint avança depois que seu
  // tipo é aceito por ao menos um canal.
  const context = createLocaleContext(config.localization.locale);
  const notifications = buildAlertNotifications(ctx, context).filter(n => changedTypes.includes(n.type));
  if (notifications.length === 0) {
    saveState({ alertFingerprint: alertFingerprintAfterDelivery(prevAlertFp, currAlertFp, []) });
    return;
  }

  // `badge` é a contagem do ícone (Badging API, iOS 16.4+): as linhas CRÍTICAS do
  // sino, a mesma conta que o app aberto faz sobre os mesmos fatos do
  // /api/alertas. Vai em cada tentativa: se o primeiro tipo falhar, qualquer
  // outro que chegar ainda atualiza o ícone. `0` limpa quando não há crítico.
  // Transação sem categoria ficaria em dezenas o ano inteiro e treinaria o olho
  // a ignorar o número; só críticos é normalmente zero e sempre acionável.
  const badge = await _bellCriticalCount();

  // Tipos confirmados em algum canal; o fallback só registra os que faltarem.
  const deliveredTypes = [];
  if (webPushConfigured()) {
    for (const n of notifications) {
      // Tag por tipo: um alerta não pode substituir a notificação de transações
      // novas, nem a de outro tipo na tela de bloqueio.
      const result = await broadcastWebPush({
        title: n.title, body: n.body, path: n.path,
        tag:   `actualplus-alert-${n.type}`,
        badge,
      }, { more: count => context.t('notifications:newTxns.more', { count }) });
      if (result.sent > 0) {
        deliveredTypes.push(n.type);
        _recordPushType(n.type, ctx, context);
        log(`🚨 Alerta "${n.title}" enviado por Web Push para ${result.sent} aparelho(s)`);
      }
    }
    if (changedTypes.every(type => deliveredTypes.includes(type))) {
      saveState({ alertFingerprint: currAlertFp });
      return;
    }
    // Qualquer tipo sem aparelho alcançável precisa do fallback; sucessos já
    // confirmados continuam deduplicados se o Pushover não estiver disponível.
    saveState({
      alertFingerprint: alertFingerprintAfterDelivery(prevAlertFp, currAlertFp, deliveredTypes),
    });
    log('📭 Web Push não entregou todos os tipos — alerta segue para o Pushover');
  }

  if (!config.pushover.user || !config.pushover.token) {
    if (!webPushConfigured()) {
      saveState({ alertFingerprint: alertFingerprintAfterDelivery(prevAlertFp, currAlertFp, []) });
    }
    return;
  }
  // Fallback agregado: uma mensagem só, com TODOS os alertas presentes (não só
  // os que mudaram) — o Pushover é o canal de quem não tem o PWA, e ali o
  // conjunto inteiro é a informação.
  const fallbackCtx = deliveredTypes.includes('bill-overdraft') ? { ...ctx, billPaidOverdraft: [] } : ctx;
  const { title, body, path } = buildAlertNotification(fallbackCtx, context);
  const url = _deepLink(path);
  const delivery = await sendPushover(title, body, { priority: 1, url,
    urlTitle: url ? context.t('notifications:pushover.viewDetails') : undefined, sound: ALERT_SOUND });
  if (!delivery.accepted) {
    // Sem aceite do Pushover e sem Web Push confirmado, nada foi entregue: não
    // registra o canal e mantém os tipos pendentes para o próximo tick.
    saveState({
      alertFingerprint: alertFingerprintAfterDelivery(prevAlertFp, currAlertFp, deliveredTypes),
    });
    warn('📭 Pushover não confirmou a entrega — alertas pendentes seguem para o próximo tick');
    return;
  }
  // O fallback agregado também é entrega: registra os tipos que o Web Push não
  // alcançou, com a mesma chave que o alerta ativo usa.
  for (const n of notifications) {
    if (!deliveredTypes.includes(n.type)) _recordPushType(n.type, ctx, context);
  }
  saveState({ alertFingerprint: currAlertFp });
}

// Notificação de fim de tick: o alerta acionável (Web Push, com o Pushover de
// fallback). Transação nova sai na fase `webPushNewTxns`; falha, por
// `sendErrorAlert`.
async function doNotifications(ctx) {
  if (DRY_RUN) {
    log('📭 [dry-run] Notificações suprimidas (state não persiste, evita spam)');
    return;
  }
  if (ANY_EMAIL_FLAG || NO_NOTIFY) return;

  await _sendAlertNotification(ctx);
}

// ─── EARLY-EXIT RUNNERS ───────────────────────────────────────────────────────

async function runAnnualReview(now = new Date()) {
  if (!config.email.smtpHost || !wantsChannel('annual', 'email')) {
    out('STATUS:FAIL:email indisponível');
    process.exitCode = 1;
    return;
  }
  try {
    if (!DRY_RUN) {
      const period = closedReportPeriod('annual', dates.isoDateBRT(now));
      await sendAnnualReviewEmail(period);
      markReportPeriodSent('annual', null);
    }
    out('STATUS:OK');
  } catch (e) {
    warn(`⚠️  Revisão anual falhou: ${errMsg(e)}`);
    out('STATUS:FAIL:email-nao-enviado');
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

async function runMonthlySpendingReport() {
  if (!config.email.smtpHost) {
    warn('⚠️  EMAIL_SMTP_HOST não configurado — relatório de despesas requer email.');
    out('STATUS:FAIL:email não configurado');
    process.exit(1);
  }
  try {
    await sendMonthlySpendingReportEmail();
    out('STATUS:OK');
  } catch (e) {
    warn(`⚠️  Relatório de despesas mensais falhou: ${errMsg(e)}`);
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    // O envio abre o SDK para o contexto do orçamento; sem fechar, o processo
    // filho do daemon fica vivo depois do e-mail e o trigger nunca conclui.
    await shutdown();
  }
}

async function runBig4Report() {
  if (!config.email.smtpHost) {
    warn('⚠️  EMAIL_SMTP_HOST não configurado — relatório Plano Consciente requer email.');
    out('STATUS:FAIL:email não configurado');
    process.exit(1);
  }
  try {
    await sendBig4ReportEmail();
    out('STATUS:OK');
  } catch (e) {
    warn(`⚠️  Relatório Plano Consciente falhou: ${errMsg(e)}`);
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

/**
 * Importação manual explícita dos dados que o banco/Passport já coletou.
 * Não pede coleta, não abre navegador e não depende de credenciais antigas,
 * catálogo de itens nem configuração de GitHub/TOTP.
 */
async function runPluggyImportOnly() {
  log('🏦 Importando no Actual Budget os dados já coletados (sem pedir coleta)...');
  try {
    await _refreshBudget();
    const { failed, newTransactions } = await runPluggyBankSync();
    _registrarImportacaoManual(newTransactions, 'manual');
    if (newTransactions.length > 0) {
      log(`\n🆕 ${newTransactions.length} transação(ões) nova(s) importada(s):`);
      for (const t of newTransactions)
        log(`  • ${t.account} | ${t.date} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${t.notes || '—'}`);
    } else {
      log('\n📭 Nenhuma transação nova importada');
    }
    if (failed.length) {
      out(`AB_FAIL:${failed.map(f => f.name).join(', ')}`);
      if (!DRY_RUN) markPluggyConnectionFailure('falha ao importar o extrato no Actual');
      out('STATUS:FAIL:AB_FAIL');
      process.exitCode = 1;
    } else {
      if (!DRY_RUN) markPluggySyncSuccess();
      out('STATUS:OK');
    }
  } catch (e) {
    warn(`⚠️  Importação do extrato falhou: ${errMsg(e)}`);
    if (!DRY_RUN) markPluggyConnectionFailure(errMsg(e));
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

/**
 * Importação manual de UMA conta já ligada à Pluggy no orçamento. Não toca
 * catálogo, não pede coleta e não exige credenciais da API oficial.
 * @param {string} accountId id da conta no orçamento
 */
async function runAccountImportOnly(accountId) {
  let conta;
  try {
    conta = listPluggyAccounts().find(a => a.id === accountId);
  } catch (e) {
    warn(`⚠️  Importação da conta: orçamento ilegível (${errMsg(e)})`);
    out('STATUS:FAIL:orçamento ilegível');
    process.exitCode = 1;
    await shutdown();
    return;
  }
  if (!conta) {
    warn(`⚠️  Importação da conta: conta ${accountId} não está ligada à Pluggy no orçamento.`);
    out('STATUS:FAIL:conta não é conta Pluggy');
    process.exitCode = 1;
    await shutdown();
    return;
  }

  log('🏦 Importando no Actual Budget os dados já coletados desta conta (sem pedir coleta)...');
  try {
    await _refreshBudget();
    const { failed, newTransactions } = await runBankSyncForAccountId(accountId);
    _registrarImportacaoManual(newTransactions, 'conta');
    // Só contagens: o log vai para o journal e não carrega conta, data, valor ou descrição.
    if (newTransactions.length > 0) log(`\n🆕 ${newTransactions.length} transação(ões) nova(s) importada(s)`);
    else log('\n📭 Nenhuma transação nova importada');
    if (failed.length) {
      out(`AB_FAIL:${failed.map(f => f.name).join(', ')}`);
      warn(`⚠️  Importação da conta: ${failed.length} conta(s) falharam no import`);
      if (!DRY_RUN) markPluggyConnectionFailure('falha ao importar o extrato no Actual');
      out('STATUS:FAIL:AB_FAIL');
      process.exitCode = 1;
    } else {
      if (!DRY_RUN) markPluggySyncSuccess();
      out('STATUS:OK');
    }
  } catch (e) {
    warn(`⚠️  Importação da conta falhou: ${errMsg(e)}`);
    if (!DRY_RUN) markPluggyConnectionFailure(errMsg(e));
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

async function runOpenFinanceExtractOnly() {
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) {
    warn('⚠️  Credenciais Pluggy não configuradas (PLUGGY_CLIENT_ID / PLUGGY_CLIENT_SECRET).');
    out('STATUS:FAIL:Pluggy não configurado');
    process.exit(1);
  }
  log('📂 Open Finance Extract forçado...');
  let failedCount = 0;
  try {
    const { runOpenFinanceExtract } = require('../pluggy/extract.js');
    const items = _distinctPluggyItems();

    const months = openFinanceMonthsToExtract(loadState(), new Date());
    if (months.length === 0) {
      log('  ℹ️  Nenhum mês fechado disponível para extração (dentro de 90 dias).');
    } else {
      const result = await runOpenFinanceExtract(items, months, { force: true, dryRun: DRY_RUN });
      if (!DRY_RUN) saveState({ lastOpenFinanceExtract: dates.monthKey() });
      failedCount = result.failed.length;
    }
    if (failedCount > 0) {
      out(`STATUS:PARTIAL:${failedCount}`);
      process.exitCode = 1;
    } else {
      out('STATUS:OK');
    }
  } catch (e) {
    warn(`⚠️  Open Finance Extract falhou: ${errMsg(e)}`);
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

/**
 * Backfill do arquivo Open Finance: os meses fechados que a janela de 90 dias do
 * tick nunca alcança.
 *
 * Três escolhas que a implementação não pode perder:
 *
 * - **`transactionsOnly`.** `/accounts`, `/investments` e `/identity` respondem
 *   sempre o estado ATUAL. Numa pasta de 2025 recém-criada não há snapshot
 *   anterior para o write-once proteger, então gravá-los carimbaria a foto de
 *   hoje como a daquele mês. Arquivar não é falsificar.
 * - **`force: false`.** O backfill é retomável: mês já selado com `.complete`
 *   é pulado, e uma varredura interrompida continua de onde parou sem rebaixar
 *   nada do que já estava lá.
 * - **Não carimba `lastOpenFinanceExtract`.** Esse gate descreve a janela do
 *   tick; escrevê-lo aqui faria uma operação manual de arquivo mentir sobre a
 *   última extração agendada.
 *
 * Também não é um `--force-*`: fica fora de `_anyForceFlag` em `sync.js`, então
 * nunca vira trigger do daemon. Uma varredura de duas dezenas de meses × contas
 * seguraria o loop por minutos, e o daemon tem janelas a cumprir.
 *
 * @param {number} monthsBack teto de varredura, em meses fechados
 */
async function runOpenFinanceBackfillOnly(monthsBack) {
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) {
    warn('⚠️  Credenciais Pluggy não configuradas (PLUGGY_CLIENT_ID / PLUGGY_CLIENT_SECRET).');
    out('STATUS:FAIL:Pluggy não configurado');
    process.exit(1);
  }
  const months = openFinanceBackfillMonths(monthsBack, new Date());
  log(`📚 Open Finance backfill — varrendo ${months.length} mês(es): ${months[0]} … ${months[months.length - 1]}`);
  log('   (mês sem movimento não vira pasta; mês já completo é pulado)');
  try {
    const { runOpenFinanceExtract } = require('../pluggy/extract.js');
    const result = await runOpenFinanceExtract(_distinctPluggyItems(), months, {
      force: false, dryRun: DRY_RUN, transactionsOnly: true,
    });
    out(`BACKFILL:extracted=${result.extracted.length}:skipped=${result.skipped.length}:failed=${result.failed.length}`);
    if (result.failed.length > 0) {
      out(`STATUS:PARTIAL:${result.failed.length}`);
      process.exitCode = 1;
    } else {
      out('STATUS:OK');
    }
  } catch (e) {
    warn(`⚠️  Open Finance backfill falhou: ${errMsg(e)}`);
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

async function runActualSyncOnly() {
  log(`🏦 Forçando bank sync do Actual Budget — ${config.actualBudget.accounts.length} contas`);
  try {
    await _refreshBudget();
    const { failed, newTransactions } = await runBankSync();
    _registrarImportacaoManual(newTransactions, 'reprocessamento');
    if (newTransactions.length > 0) {
      log(`\n🆕 ${newTransactions.length} transação(ões) nova(s) importada(s):`);
      for (const t of newTransactions)
        log(`  • ${t.account} | ${t.date} | ${formatAmount(t.amount, accountCurrency(t.account))} | ${t.notes || '—'}`);
    } else {
      log('\n📭 Nenhuma transação nova importada');
    }
    if (failed.length) {
      out(`AB_FAIL:${failed.map(f => f.name).join(', ')}`);
      if (!DRY_RUN) markPluggyConnectionFailure('falha ao importar o extrato no Actual');
      out('STATUS:FAIL:AB_FAIL');
      process.exitCode = 1;
    } else {
      if (!DRY_RUN) markPluggySyncSuccess();
      out('STATUS:OK');
    }
  } catch (e) {
    warn(`⚠️  Bank sync falhou: ${errMsg(e)}`);
    if (!DRY_RUN) markPluggyConnectionFailure(errMsg(e));
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

async function runMonthlyRetroactive(year, month) {
  const monthLabel = String(month).padStart(2, '0') + '/' + year;
  log(`🔄 Modo retroativo: gerando relatório executivo de ${monthLabel}...`);

  if (!config.email.smtpHost) {
    warn('⚠️  EMAIL_SMTP_HOST não configurado — relatório retroativo requer email.');
    out('STATUS:FAIL:email não configurado');
    process.exit(1);
  }

  try {
    const { sendExecutiveReport } = require('../email');
    const asOfDate = dates.abDateInt(new Date(year, month));
    const reportData = fetchExecutiveReportData(year, month, {
      investmentAccountName: aporteAccountNames().investmentName,
      savingsAccountName:    aporteAccountNames().savingsName,
      asOfDate,
    });
    const monthlyExtras = await fetchMonthlyReportExtras({
      ...big4Cfg(),
      investmentTarget:    config.actualBudget.investmentTarget,
      savingsTarget:       config.actualBudget.savingsTarget,
      reserveTargetMonths: config.actualBudget.reserveTargetMonths,
      year, month,
    });
    _attachMonthlyExtras(reportData, monthlyExtras);
    reportData.retroactive = { year, month };
    // Nada posterior ao fechamento do mês: o store tem a leitura de hoje, e o
    // relatório de um mês antigo mostrava dólar/Selic/CDI/IPCA do futuro do
    // período. Sem histórico que cubra o mês, a seção simplesmente não sai.
    reportData.mercado = require('../actual/indicadores.js').readIndicatorsAsOf(year, month);
    reportData.reading = await _executiveReading(null, reportData);

    if (DRY_RUN) {
      log('📧 [dry-run] Relatório executivo retroativo não enviado.');
    } else {
      await sendExecutiveReport(config.email, reportData, emailLocaleContext());
    }
    out('STATUS:OK');
  } catch (e) {
    warn(`⚠️  Relatório retroativo falhou: ${errMsg(e)}`);
    out(`STATUS:FAIL:${e.code || e.constructor?.name || 'Error'}`);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

module.exports = {
  setFlags,
  PHASES,
  LIGHT_PHASES,
  runPhases,
  doStructuredOutput,
  doLightStructuredOutput,
  PROPOSAL_SOURCES, syncProposals,
  doIndicadores, doFeriados, doBancosBcb, doForecastSnapshot, doMeliProposals, doAmazonProposals, doDebtCorrections, doDebtPaymentSplits,
  doErrorNotifications,
  doConsentHealthCheck,
  doOpenFinanceExtract,
  doNotifications,
  sendBig4ReportEmail,
  sendMonthlySpendingReportEmail,
  _alertContext,
  _markCreditSignals,
  _recordReportEmail,
  _alertTimestamp,
  _reconcileAlertHistory,
  _localizedFailureLines,
  _localizedMissedReportLines,
  _attachMonthlyExtras,
  _autoRepairSdk,
  runMonthlySpendingReport,
  runBig4Report,
  runAnnualReview,
  _registrarImportacaoManual,
  runPluggyImportOnly,
  runAccountImportOnly,
  runOpenFinanceExtractOnly,
  runOpenFinanceBackfillOnly,
  runActualSyncOnly,
  runMonthlyRetroactive,
};
