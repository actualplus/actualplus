'use strict';
// @ts-check
// Temporal gates, markers e circuit breakers.
// Extraído de lib/utils.js (refactor: code-quality-test-coverage).

const config = require('../config/config.js');
const { defaultFor } = require('../config/config-schema.js');
const dates  = require('./dates.js');

// Importa de state.js. Usa o objeto inteiro (não destructuring) para evitar
// warning de "non-existent property" durante carregamento circular:
// state.js → utils.js → gates.js → state.js.
// Como state.js usa Object.assign (não substitui exports), a referência capturada
// é a mesma que state.js popula ao final — as chamadas em runtime resolvem ok.
const state = require('./state.js');

function todayStr() {
  return dates.isoDate();
}

// Gates de email marcam `lastX` com o INSTANTE do envio (ISO completo, UTC),
// nunca só a data: a página Sobre (via /api/diagnostics) exibe o horário real, e
// um valor date-only era lido como meia-noite UTC — 21:00 da véspera em BRT.
// `_sentToday` compara o DIA em BRT dos dois lados, qualquer que seja o TZ do
// processo.
function _sentToday(lastIso, _now = new Date()) {
  if (!lastIso) return false;
  return dates.isoDateBRT(new Date(lastIso)) === dates.isoDateBRT(_now);
}

// ─── EXECUÇÃO DIÁRIA ─────────────────────────────────────────────────────────

function isFirstRunOfDay() {
  return state.loadState().date !== todayStr();
}

function markDayRun() {
  state.saveState({ date: todayStr() });
}

// ─── CRASH STORM GUARD ───────────────────────────────────────────────────────

const CRASH_STORM_THRESHOLD  = 5;
const CRASH_STORM_WINDOW_MS  = 30 * 60 * 1000;

function markDaemonStart() {
  const now     = Date.now();
  const st      = state.loadState();
  const recent  = (st.lastRestarts ?? []).filter(ts => (now - ts) < CRASH_STORM_WINDOW_MS);
  recent.push(now);
  state.saveState({ lastRestarts: recent });
}

function isCrashStorm(_state = null) {
  const now    = Date.now();
  const st     = _state ?? state.loadState();
  const recent = (st.lastRestarts ?? []).filter(ts => (now - ts) < CRASH_STORM_WINDOW_MS);
  return recent.length >= CRASH_STORM_THRESHOLD;
}

function markDaemonSuccess() {
  state.saveState({ lastRestarts: [] });
}

// ─── PLUGGY IMPORT: SUCESSO E FALHA ──────────────────────────────────────────

/** `lastPluggyImport` é a última importação bem-sucedida do extrato (botão da
 * topbar e Sobre). `lastPluggySync` era gravado pela coleta no banco e fica só
 * no estado, sem leitura. O sucesso limpa o erro real de importação. */
function markPluggySyncSuccess() {
  state.saveState({
    lastPluggyImport:   new Date().toISOString(),
    pluggyImportError:    null,
    pluggyImportErrorAt:  null,
  });
}

const PLUGGY_ERROR_MAX_CHARS = 200;

/**
 * A mensagem de falha que vai para o estado: só a primeira linha, URLs sem
 * query string nem fragmento (o callback do login traz `code=`), no máximo
 * PLUGGY_ERROR_MAX_CHARS.
 * @param {string} message
 */
function _syncErrorForState(message) {
  const firstLine = String(message ?? '').split('\n')[0].trim();
  return firstLine
    .replace(/(https?:\/\/[^\s?#"']*)[?#][^\s"']*/g, '$1')
    .slice(0, PLUGGY_ERROR_MAX_CHARS);
}

/**
 * Falha do extrato sem backoff: conexão Pluggy sem sucesso ou importação
 * parcial no Actual. `lastPluggyImport` continua sendo o último sucesso; Sobre e
 * o sino comparam os dois horários.
 * @param {string} message
 */
function markPluggyConnectionFailure(message) {
  state.saveState({
    pluggyImportError:   _syncErrorForState(message),
    pluggyImportErrorAt: new Date().toISOString(),
  });
}

// ─── DOWNLOAD DO ORÇAMENTO ───────────────────────────────────────────────────
// `lastBudgetDownload` é a última releitura BEM-SUCEDIDA do orçamento (menu
// "Atualizar", item Dados do orçamento). Falha grava mensagem + horário da
// tentativa e não apaga o sucesso anterior; o próximo sucesso limpa os dois.

/** @param {string} message */
function markBudgetDownloadFailure(message) {
  state.saveState({
    budgetDownloadLastError:   _syncErrorForState(message),
    budgetDownloadLastErrorAt: new Date().toISOString(),
  });
}

function markBudgetDownloadRun() {
  state.saveState({
    lastBudgetDownload:        new Date().toISOString(),
    budgetDownloadLastError:   null,
    budgetDownloadLastErrorAt: null,
  });
}

// ─── CIRCUIT BREAKER: ERROS FATAIS ──────────────────────────────────────────

const FATAL_ERROR_ALERT_COOLDOWN_MS = 5 * 60 * 1000;

function shouldSendFatalErrorAlert(_state = null) {
  const st   = _state ?? state.loadState();
  const last = st.lastFatalErrorAlertAt;
  if (!last) return true;
  return Date.now() - new Date(last).getTime() > FATAL_ERROR_ALERT_COOLDOWN_MS;
}

function markFatalErrorAlerted() {
  state.saveState({ lastFatalErrorAlertAt: new Date().toISOString() });
}

// ─── ALERTA DE MISMATCH DE VERSÃO SDK ↔ SYNC-SERVER ─────────────────────────
// 1 alerta por par de versões — novo par (nova atualização do server) re-alerta.

/** @param {string} pair ex.: "26.6.0→26.7.0" */
function shouldSendVersionMismatchAlert(pair) {
  return state.loadState().lastSdkVersionAlert !== pair;
}

/** @param {string} pair */
function markVersionMismatchAlerted(pair) {
  state.saveState({ lastSdkVersionAlert: pair });
}

// ─── ALERTA DE CONFIG DE CONTAS ↔ ORÇAMENTO ─────────────────────────────────
// Mesma forma do gate acima, e pelo mesmo motivo: a divergência persiste até
// alguém editar o .env, então alertar por tick viraria ruído a cada 4 horas e o
// alerta deixaria de ser lido. Um alerta por CONJUNTO de problemas — renomear
// outra conta muda o fingerprint e re-alerta. Voltar ao estado íntegro limpa a
// marca, para que a mesma divergência, se reaparecer, alerte de novo.

/** @param {string} fingerprint de checkAccountConfig */
function shouldSendAccountConfigAlert(fingerprint) {
  return state.loadState().lastAccountConfigAlert !== fingerprint;
}

/** @param {string|null} fingerprint `null` quando a config voltou a bater */
function markAccountConfigAlerted(fingerprint) {
  state.saveState({ lastAccountConfigAlert: fingerprint });
}

/**
 * Achados que ainda não foram avisados. Quem some do conjunto persistido sai
 * dele e volta a alertar se reaparecer. Sem conjunto (primeira execução depois
 * da troca), um fingerprint antigo igual ao atual vale como semente: o que já
 * foi avisado não é reenviado.
 * @param {string[]} keys  chaves dos achados de agora
 * @param {string|null} fingerprint  fingerprint do conjunto de agora
 * @returns {string[]}
 */
function newImportIntegrityKeys(keys, fingerprint) {
  const saved = state.loadState();
  /** @type {string[]} */
  let known = [];
  if (Array.isArray(saved.importIntegrityAlertKeys)) known = saved.importIntegrityAlertKeys;
  else if (fingerprint && saved.lastImportIntegrityAlert === fingerprint) known = keys;
  return keys.filter(key => !known.includes(key));
}

/** @param {string[]} keys chaves dos achados de agora (a lista vazia limpa o conjunto) */
function markImportIntegrityKeys(keys) {
  state.saveState({ importIntegrityAlertKeys: keys, lastImportIntegrityAlert: null });
}

// ─── ALERTA DE DIVERGÊNCIA DE SALDO (RAZÃO × BANCO) ─────────────────────────
// Dois estados, e o primeiro é o que evita o falso positivo: `Seen` guarda a
// divergência vista no tick completo ANTERIOR, `Alert` guarda a que já foi
// avisada.
//
// A regra dos dois ticks existe porque o saldo da Pluggy é do último update do
// item e o razão é do último bank sync — entre os dois há uma janela em que a
// divergência é transitória e REAL (duas instituições atualizam em horários
// diferentes no mesmo dia). Sem esta regra a guarda viraria
// gerador de falso positivo, e o custo de exigir a confirmação é só atrasar o
// aviso até a janela seguinte.
//
// O fingerprint carrega conta + centavos da diferença: divergência que persista
// com o mesmo valor alerta UMA vez e só volta a alertar quando o valor muda —
// que é exatamente quando algo novo aconteceu. Offset legítimo e constante se
// cala sozinho, sem precisar de allowlist.

/** @param {string} fingerprint de checkBalanceDrift */
function shouldSendBalanceDriftAlert(fingerprint) {
  const st = state.loadState();
  return st.lastBalanceDriftSeen === fingerprint && st.lastBalanceDriftAlert !== fingerprint;
}

/** @param {string|null} fingerprint `null` quando o saldo voltou a bater */
function markBalanceDriftSeen(fingerprint) {
  state.saveState({ lastBalanceDriftSeen: fingerprint });
}

/** @param {string|null} fingerprint `null` quando o saldo voltou a bater */
function markBalanceDriftAlerted(fingerprint) {
  state.saveState({ lastBalanceDriftAlert: fingerprint });
}

// ─── AVISO DE COMPRA DA WALLET SEM PAR ───────────────────────────────────────
// O mesmo conjunto uma vez por dia; um conjunto diferente avisa na hora. O
// tick completo roda quatro vezes por dia, então sem o dia no carimbo o mesmo
// aviso sairia de novo às 13h, 19h e 22h.

/** @param {string} fingerprint */
function shouldSendCapturaSemParAlert(fingerprint) {
  const st = state.loadState();
  if (!st.lastCapturaSemParAt) return true;
  if (st.lastCapturaSemParFingerprint !== fingerprint) return true;
  return !_sentToday(st.lastCapturaSemParAt);
}

/** @param {string} fingerprint */
function markCapturaSemParAlerted(fingerprint) {
  state.saveState({ lastCapturaSemParFingerprint: fingerprint, lastCapturaSemParAt: new Date().toISOString() });
}

// ─── ALERTA DE DIVERGÊNCIA DE INVESTIMENTO ───────────────────────────────────
// Mesmo padrão do gate acima: dois estados para evitar falso positivo, fingerprint
// com conta + centavos da diferença para silenciar offset legítimo e constante.

/** @param {string} fingerprint de buildInvestmentsView (accountId:diffCents) */
function shouldSendInvestmentDriftAlert(fingerprint) {
  const st = state.loadState();
  return st.lastInvestmentDriftSeen === fingerprint && st.lastInvestmentDriftAlert !== fingerprint;
}

/** @param {string|null} fingerprint */
function markInvestmentDriftSeen(fingerprint) {
  state.saveState({ lastInvestmentDriftSeen: fingerprint });
}

/** @param {string|null} fingerprint */
function markInvestmentDriftAlerted(fingerprint) {
  state.saveState({ lastInvestmentDriftAlert: fingerprint });
}

// Auto-reparo do SDK: UMA tentativa por par de versões, e o teto é a peça de
// segurança do recurso. O reparo termina pedindo restart do daemon; se o install
// "passar" sem resolver, a próxima subida detecta o mesmo par e tentaria de novo
// — restart a cada 60s (`RestartSec` do unit), transformando degradado em morto.
// Na segunda passagem do mesmo par sobra só o alerta.
/** @param {string} pair @returns {boolean} */
function shouldAutoRepairSdk(pair) {
  return state.loadState().lastSdkAutoRepair !== pair;
}

/** @param {string} pair */
function markSdkAutoRepairAttempted(pair) {
  state.saveState({ lastSdkAutoRepair: pair });
}

// ─── AVISO DE VERSÃO NOVA DO SERVIDOR (Web Push) ────────────────────────────
// 1 push por publicação. Restart sem troca de código não dispara.
// O argumento build é opcional para os chamadores que só conhecem a versão.
// `null`/ausente = primeira vez,
// tratada pelo chamador (marca em silêncio, não notifica — nenhum "update"
// aconteceu).
/** @param {string} version @param {string} [build] @returns {boolean} */
function shouldNotifyServerVersionUpdate(version, build) {
  const snapshot = state.loadState();
  const seen = snapshot.lastServerVersionNotified;
  if (build != null) return seen != null && (seen !== version || snapshot.lastServerBuildNotified !== build);
  return seen != null && seen !== version;
}

/** @param {string} version @param {string} [build] */
function markServerVersionNotified(version, build) {
  state.saveState({ lastServerVersionNotified: version, ...(build == null ? {} : { lastServerBuildNotified: build }) });
}

// ─── BACKOFF EXPONENCIAL: LLM API ────────────────────────────────────────────

const LLM_BACKOFF_BASE_MS = 60 * 60 * 1000;
const LLM_BACKOFF_CAP_MS  =  8 * 60 * 60 * 1000;

function isLlmBackingOff(_state = null, _now = null) {
  const st    = _state ?? state.loadState();
  const next  = st.llmNextRetry ?? st.claudeNextRetry ?? null;
  if (!next) return false;
  const nowMs = _now !== null ? _now : Date.now();
  return nowMs < new Date(next).getTime();
}

function markLlmFailure() {
  const st     = state.loadState();
  const count  = (st.llmFailureCount ?? st.claudeFailureCount ?? 0) + 1;
  const backMs = Math.min(LLM_BACKOFF_BASE_MS * (2 ** (count - 1)), LLM_BACKOFF_CAP_MS);
  const next   = new Date(Date.now() + backMs);
  // Write new keys AND clear old keys so migration is one-time
  state.saveState({ llmFailureCount: count, llmNextRetry: next.toISOString(), claudeFailureCount: null, claudeNextRetry: null });
  return { backoffMin: Math.round(backMs / 60_000), count };
}

function markLlmSuccess() {
  state.saveState({ llmFailureCount: 0, llmNextRetry: null, claudeFailureCount: null, claudeNextRetry: null });
}

// Backoff POR PROVEDOR: o 429 persistente do principal não pode travar a reserva.
// `llmProviders[id] = {failureCount, nextRetry}`; as chaves `llmFailureCount` e
// `llmNextRetry` seguem como AGREGADO (maior contagem, retomada mais tardia), que a
// tela Sobre e o daemon já leem. Estado de antes do mapa (só as chaves agregadas)
// vale SOMENTE para o provedor principal de hoje — o único que existia na época;
// a reserva e qualquer outro provedor nunca receberam aquele 429. A primeira falha
// do principal com esse estado o migra para `llmProviders[principal]`.

/** @param {Record<string, any>} st @param {string} provider */
function _providerEntry(st, provider) {
  const own = st.llmProviders?.[provider];
  if (own) return own;
  if (st.llmProviders && Object.keys(st.llmProviders).length > 0) return null;
  if (provider !== config.llm?.provider) return null;
  const next = st.llmNextRetry ?? st.claudeNextRetry ?? null;
  return next ? { failureCount: st.llmFailureCount ?? st.claudeFailureCount ?? 0, nextRetry: next } : null;
}

/** @param {Record<string, {failureCount: number, nextRetry: string|null}>} providers */
function _aggregate(providers) {
  const entries = Object.values(providers).filter(e => e && e.failureCount > 0);
  const next = entries.map(e => e.nextRetry).filter(Boolean).sort().pop() ?? null;
  return {
    llmFailureCount: entries.reduce((max, e) => Math.max(max, e.failureCount), 0),
    llmNextRetry: next, claudeFailureCount: null, claudeNextRetry: null,
  };
}

/** @param {string} provider @param {Record<string, any>|null} [_state] @param {number|null} [_now] */
function isProviderBackingOff(provider, _state = null, _now = null) {
  const entry = _providerEntry(_state ?? state.loadState(), provider);
  if (!entry?.nextRetry) return false;
  return (_now !== null ? _now : Date.now()) < new Date(entry.nextRetry).getTime();
}

/** @param {string} provider */
function markProviderFailure(provider) {
  const st = state.loadState();
  const providers = { ...st.llmProviders };
  const count = (_providerEntry(st, provider)?.failureCount ?? 0) + 1;
  const backMs = Math.min(LLM_BACKOFF_BASE_MS * (2 ** (count - 1)), LLM_BACKOFF_CAP_MS);
  providers[provider] = { failureCount: count, nextRetry: new Date(Date.now() + backMs).toISOString() };
  state.saveState({ llmProviders: providers, ..._aggregate(providers) });
  return { backoffMin: Math.round(backMs / 60_000), count };
}

/** @param {string} provider */
function markProviderSuccess(provider) {
  const st = state.loadState();
  const providers = { ...st.llmProviders };
  if (!_providerEntry(st, provider)) return;
  delete providers[provider];
  state.saveState({ llmProviders: providers, ..._aggregate(providers) });
}

// ─── SILÊNCIO BANCÁRIO ──────────────────────────────────────────────────────

function isBankQuietHours(_now, startH, endH) {
  if (startH === endH) return false;
  const h = (_now || new Date()).getHours();
  if (startH < endH) return h >= startH && h < endH;
  return h >= startH || h < endH;
}

// ─── FERIADOS E MARCOS DO MÊS ────────────────────────────────────────────────
// Funções puras de data — importadas de dates.js (sem deps de estado).
const { isFirstBusinessDayOfMonth, isFirstCalendarDayOfMonth } = dates;

// ─── RECUPERAÇÃO DE JANELA PERDIDA ───────────────────────────────────────────
// Os gates de Agenda e Resumo diário têm piso de hora (a primeira/última janela configurada), mas NÃO têm teto: se a janela pretendida
// passou sem envio (daemon fora do ar, rede caída), o próximo tick do mesmo dia
// envia atrasado. Sem isso, uma queda de rede das 7h às 19h descartava a agenda
// do dia em definitivo — o tick que rodava na volta encontrava o gate fechado
// e não tinha o que enviar (apagão de 03–04/08).
//
// Para os diários, a recuperação é intradiária: `_sentToday` continua sendo a trava, então
// um envio perdido em dia anterior não ressuscita.

/**
 * Envio ocorrendo depois da janela pretendida — o corpo do e-mail sinaliza atraso.
 * @param {number} windowHour hora em que o envio deveria ter saído
 * @param {Date} [_now]
 */
function isLateSend(windowHour, _now = new Date()) {
  return _now.getHours() > windowHour;
}

/**
 * Relatório diário enviado depois da sua janela: a Agenda pertence à PRIMEIRA
 * janela de sync e o Resumo diário à ÚLTIMA. A hora sai da Configuração, nunca
 * escrita à mão — o Resumo comparava com 21 enquanto a janela da noite era 22, e
 * todo envio no horário saía "fora do horário habitual". Janelas desligadas
 * (lista vazia) caem no default do schema.
 */
function _syncWindowHours() {
  const configured = config.daemon.syncWindows;
  return configured.length > 0 ? configured : defaultFor('daemon.syncWindows');
}

function _lastSyncWindowHour() {
  const windows = _syncWindowHours();
  return windows[windows.length - 1];
}

/**
 * @param {'morning'|'night'} report
 * @param {Date} [_now]
 */
function isReportLate(report, _now = new Date()) {
  const windows = _syncWindowHours();
  const windowHour = report === 'morning' ? windows[0] : windows[windows.length - 1];
  return isLateSend(windowHour, _now);
}

// ─── GATE: RELATÓRIO SEMANAL ─────────────────────────────────────────────────

function shouldEmitWeeklyReport(_now = new Date()) {
  if (_now.getDay() !== 1) return false;
  return !_sentToday(state.loadState().lastWeeklyReport, _now);
}

function markWeeklyReportSent() {
  state.saveState({ lastWeeklyReport: new Date().toISOString() });
}

// ─── GATE: EMAIL DIÁRIO ──────────────────────────────────────────────────────

function shouldSendDailyEmail(_now = new Date()) {
  if (_now.getHours() < _lastSyncWindowHour()) return false;
  return !_sentToday(state.loadState().lastDailyEmail, _now);
}

function markDailyEmailSent(_now = new Date()) {
  state.saveState({ lastDailyEmail: _now.toISOString() });
}

// ─── GATE: BRIEFING DA MANHÃ ─────────────────────────────────────────────────

function shouldSendMorningBriefing(_now = new Date()) {
  if (_now.getHours() < 7) return false;
  return !_sentToday(state.loadState().lastMorningBriefing, _now);
}

function markMorningBriefingSent() {
  state.saveState({ lastMorningBriefing: new Date().toISOString() });
}

// ─── E-MAILS DE PERÍODO FECHADO ──────────────────────────────────────────────
// Na última janela completa do primeiro dia útil após o fechamento, o extrato
// já teve o dia para receber lançamentos atrasados. A edição fica pendente até
// ser entregue. Guardamos seu último dia (inclusive) e o instante para o Sobre.
const PERIODIC_EMAILS = /** @type {const} */ ({
  monthly: 'lastMonthlyEmail',
  big4: 'lastBig4Email',
  spending: 'lastMonthlySpendingReport',
  budget: 'lastBudgetForecastEmail',
  weekly: 'lastWeeklyEmail',
  annual: 'lastAnnualReviewEmail',
});

/** @typedef {keyof typeof PERIODIC_EMAILS} PeriodicEmail */
/** @typedef {{ from: string|null, until: string|null }} ReportEmailOutage */

/** Último fechamento anterior ao dia civil informado. */
function closedReportPeriod(report, day) {
  if (report === 'weekly') return dates.addDays(day, -1 - dates.parseIso(day).getDay());
  if (report === 'annual') return dates.addDays(day.slice(0, 4) + '-01-01', -1);
  return dates.addDays(day.slice(0, 7) + '-01', -1);
}

function _nextReportPeriod(report, closed) {
  if (report === 'weekly') return dates.addDays(closed, 7);
  if (report === 'annual') return (Number(closed.slice(0, 4)) + 1) + '-12-31';
  return dates.isoDate(dates.endOfMonth(dates.parseIso(dates.addDays(closed, 1))));
}

function _sentDay(iso) {
  // Carimbos legados somente com data já representam o dia civil.
  if (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const stamp = new Date(0);
  const ms = stamp.setTime(Date.parse(iso));
  return Number.isFinite(ms) ? dates.isoDateBRT(stamp) : null;
}

/** Instante no calendário de Brasília, comparável com o início da janela. */
function _reportTime(now) {
  const seconds = String(now.getUTCSeconds()).padStart(2, '0');
  const milliseconds = String(now.getUTCMilliseconds()).padStart(3, '0');
  return `${dates.isoDateBRT(now)}T${dates.horaMinutoBRT(now)}:${seconds}.${milliseconds}`;
}

/** Instante em que a edição vence: última janela do primeiro dia útil após o
 * fechamento (segundo dia útil para a Revisão anual), mais `delayDays` dias civis. */
function _reportDue(report, period, delayDays = 0) {
  const windows = config.daemon.syncWindows;
  const lastHour = Math.max(...(windows.length ? windows : defaultFor('daemon.syncWindows')));
  const first = dates.nextBusinessDayOnOrAfter(dates.addDays(period, 1));
  const scheduled = report === 'annual' ? dates.nextBusinessDayOnOrAfter(dates.addDays(first, 1)) : first;
  const day = dates.addDays(scheduled, delayDays);
  return `${day}T${String(lastHour).padStart(2, '0')}:00:00.000`;
}

/** Último período encerrado: enviado ou anterior ao começo da contagem. */
function _reportCursor(report, saved, start) {
  const oldSent = _sentDay(saved[PERIODIC_EMAILS[report]]);
  // O carimbo da Revisão anual também inclui envios manuais.
  const previous = saved[PERIODIC_EMAILS[report] + 'Period']
    || (report !== 'annual' && oldSent && closedReportPeriod(report, oldSent));
  if (previous) return previous;
  // Sem marca legada, preserve a edição que já podia estar pendente no último sync.
  const first = closedReportPeriod(report, start.day);
  return start.legacy ? closedReportPeriod(report, first) : first;
}

// Na atualização, só a edição vencida mais recente de cada relatório fica na fila.
function _closeBacklog(saved, start, now) {
  const stamp = _reportTime(now);
  /** @type {Record<string, string>} */
  const updates = {};
  for (const report of /** @type {PeriodicEmail[]} */ (Object.keys(PERIODIC_EMAILS))) {
    if (report === 'annual') continue;
    const cursor = _reportCursor(report, saved, start);
    let closed = cursor;
    while (_reportDue(report, _nextReportPeriod(report, _nextReportPeriod(report, closed))) <= stamp) {
      closed = _nextReportPeriod(report, closed);
    }
    if (closed !== cursor) updates[PERIODIC_EMAILS[report] + 'Period'] = closed;
  }
  return updates;
}

// Captura a data antes que o primeiro sync sobrescreva os indícios da versão
// anterior. Em instalação nova, só entra na fila o que fechar a partir de hoje.
// Registra também os intervalos sem canal de e-mail ou sem SMTP configurado.
function initPeriodicEmails(now = new Date()) {
  const saved = state.loadState();
  const updates = {};
  const reports = /** @type {PeriodicEmail[]} */ (Object.keys(PERIODIC_EMAILS));
  if (!saved.periodicEmailsStart) {
    updates.periodicEmailsStart = {
      day: _sentDay(saved.lastActualSync) || saved.date || dates.isoDateBRT(now),
      legacy: Boolean(saved.lastActualSync || saved.date
        || Object.entries(PERIODIC_EMAILS).some(([report, key]) => report !== 'annual' && saved[key])),
    };
    Object.assign(updates, _closeBacklog(saved, updates.periodicEmailsStart, now));
  }
  if (!saved.periodicEmailOutages?.annual) {
    // Na estreia do e-mail, só entra na fila uma edição cujo dia de envio
    // ainda não passou. Em instalação nova vale também o dia de instalação.
    const start = saved.periodicEmailsStart ?? updates.periodicEmailsStart;
    const day = dates.isoDateBRT(now);
    const latest = closedReportPeriod('annual', day);
    const eligible = _reportDue('annual', latest).slice(0, 10) >= day
      ? closedReportPeriod('annual', latest) : latest;
    const cursor = _reportCursor('annual', saved, start);
    if (eligible > cursor) updates.lastAnnualReviewEmailPeriod = eligible;
  }
  /** @type {Partial<Record<PeriodicEmail, ReportEmailOutage[]>>} */
  const outages = { ...saved.periodicEmailOutages };
  for (const report of reports) {
    const available = Boolean(config.email.smtpHost && wantsChannel(report, 'email'));
    const history = outages[report];
    const last = history?.at(-1);
    if (!history) {
      outages[report] = available ? [] : [{ from: null, until: null }];
    } else if (available && last?.until === null) {
      outages[report] = [...history.slice(0, -1), { ...last, until: _reportTime(now) }];
    } else if (!available && last?.until !== null) {
      outages[report] = [...history, { from: _reportTime(now), until: null }];
    } else {
      continue;
    }
    updates.periodicEmailOutages = outages;
  }
  if (Object.keys(updates).length) state.saveState(updates);
}

/**
 * @param {PeriodicEmail} report @param {Date} [now]
 * @param {{importFailed?: boolean}} [options] importação com falha segura a
 *   edição até a última janela do dia seguinte ao vencimento
 * @returns {string|null}
 */
function dueReportPeriod(report, now = new Date(), { importFailed = false } = {}) {
  const saved = state.loadState();
  const start = saved.periodicEmailsStart;
  if (!start) return null;
  /** @type {ReportEmailOutage[]} */
  const outages = saved.periodicEmailOutages?.[report] ?? [];
  if (outages.at(-1)?.until === null) return null;
  const stamp = _reportTime(now);
  // As marcas de envio continuam avançando apenas após uma entrega confirmada.
  // Pule os vencimentos dentro dos intervalos de indisponibilidade.
  for (let period = _nextReportPeriod(report, _reportCursor(report, saved, start)); ;
    period = _nextReportPeriod(report, period)) {
    const due = _reportDue(report, period);
    if (due > stamp) return null;
    if (outages.some(({ from, until }) => (!from || from <= due) && (!until || due < until))) continue;
    return importFailed && _reportDue(report, period, 1) > stamp ? null : period;
  }
}

/** @param {PeriodicEmail} report @param {string|null} period @param {Date} [now] */
function markReportPeriodSent(report, period, now = new Date()) {
  const key = PERIODIC_EMAILS[report];
  state.saveState({ [key]: now.toISOString(), ...(period ? { [key + 'Period']: period } : {}) });
}

// ─── LACUNAS DE ENVIO (RECUPERAÇÃO PÓS-QUEDA) ────────────────────────────────
// A recuperação de Agenda e Resumo diário é intradiária. Um envio perdido em dia anterior
// não volta — mas o usuário precisa saber que faltou, porque durante uma queda
// de rede o próprio alerta de erro não sai (o Pushover depende da mesma rede).

// Relatórios de cadência diária. A hora de referência segue a Configuração:
// a Agenda pela primeira janela e o Resumo diário pela última.
const DAILY_REPORTS = [
  { key: 'lastMorningBriefing', label: 'agenda do dia' },
  { key: 'lastDailyEmail',      label: 'resumo diário' },
];

/**
 * Envios de cadência diária que não saíram em dias ANTERIORES a hoje.
 * Só considera dias já encerrados — o de hoje ainda pode sair.
 * @param {Record<string,any>} st estado cru
 * @param {Date} [_now]
 * @returns {{key:string, label:string, lastSent:string|null, missedDays:number}[]}
 */
function computeMissedReports(st, _now = new Date()) {
  const today = dates.isoDateBRT(_now);
  const missed = [];
  for (const report of DAILY_REPORTS) {
    const last = st[report.key];
    if (!last) continue; // nunca enviou — não é lacuna, é config nova
    const lastDay = dates.isoDateBRT(new Date(last));
    if (lastDay >= today) continue;
    // Dias encerrados entre o último envio e ontem, inclusive.
    const missedDays = dates.daysBetween(lastDay, today) - 1;
    if (missedDays > 0) missed.push({ ...report, lastSent: lastDay, missedDays });
  }
  return missed;
}

/**
 * Já avisamos sobre este conjunto de lacunas hoje?
 * @param {{key:string, missedDays:number}[]} missed
 * @param {Date} [_now]
 */
function shouldNotifyMissedReports(missed, _now = new Date()) {
  if (missed.length === 0) return false;
  const prev = state.loadState().lastMissedReportNotice;
  if (!prev) return true;
  return prev.date !== dates.isoDate(_now) || prev.sig !== _missedSig(missed);
}

/** @param {{key:string, missedDays:number}[]} missed */
function _missedSig(missed) {
  return missed.map(m => `${m.key}:${m.missedDays}`).sort().join('|');
}

/**
 * @param {{key:string, missedDays:number}[]} missed
 * @param {Date} [_now]
 */
function markMissedReportsNotified(missed, _now = new Date()) {
  state.saveState({
    lastMissedReportNotice: { date: dates.isoDate(_now), sig: _missedSig(missed) },
  });
}

// ─── ROTEAMENTO DE NOTIFICAÇÕES ──────────────────────────────────────────────

function wantsChannel(type, channel) {
  const v = config.notify[type];
  if (v === 'off')  return false;
  if (v === 'both') return true;
  return v === channel;
}

function parseMonthlyOf(str) {
  if (!str || !/^\d{4}-\d{2}$/.test(str))
    return null;
  const [y, m] = str.split('-').map(Number);
  if (m < 1 || m > 12)
    return null;
  const now = new Date();
  const cy = now.getFullYear(), cm = now.getMonth() + 1;
  if (y > cy || (y === cy && m >= cm))
    return null;
  const monthsAgo = (cy - y) * 12 + (cm - m);
  if (monthsAgo > 13)
    return null;
  return { year: y, month: m };
}

module.exports = {
  isFirstRunOfDay, markDayRun,
  markPluggySyncSuccess,
  markPluggyConnectionFailure,
  markBudgetDownloadRun, markBudgetDownloadFailure,
  markDaemonStart, markDaemonSuccess, isCrashStorm,
  shouldSendFatalErrorAlert, markFatalErrorAlerted,
  shouldSendVersionMismatchAlert, markVersionMismatchAlerted,
  shouldSendAccountConfigAlert, markAccountConfigAlerted,
  newImportIntegrityKeys, markImportIntegrityKeys,
  shouldSendBalanceDriftAlert, markBalanceDriftSeen, markBalanceDriftAlerted,
  shouldSendInvestmentDriftAlert, markInvestmentDriftSeen, markInvestmentDriftAlerted,
  shouldSendCapturaSemParAlert, markCapturaSemParAlerted,
  shouldAutoRepairSdk, markSdkAutoRepairAttempted,
  shouldNotifyServerVersionUpdate, markServerVersionNotified,
  isLlmBackingOff, markLlmFailure, markLlmSuccess,
  isProviderBackingOff, markProviderFailure, markProviderSuccess,
  isBankQuietHours, isFirstBusinessDayOfMonth, isFirstCalendarDayOfMonth,
  isLateSend, isReportLate, shouldEmitWeeklyReport, markWeeklyReportSent,
  computeMissedReports, shouldNotifyMissedReports, markMissedReportsNotified,
  closedReportPeriod, initPeriodicEmails, dueReportPeriod, markReportPeriodSent,
  shouldSendDailyEmail, markDailyEmailSent,
  shouldSendMorningBriefing, markMorningBriefingSent,
  wantsChannel, parseMonthlyOf,
};
