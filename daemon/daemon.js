// @ts-check
'use strict';
// daemon.js — modo daemon de longa duração: substitui cron, mantém SDK do
// Actual Budget vivo entre ticks, dorme com smart sleep até o próximo gate
// temporal, e processa triggers manuais lançados via daemon-trigger.
//
// Triggers manuais são executados spawnando um child sync.js com --standalone
// (o lock do SDK do Actual Budget é single-writer, então o daemon libera o
// SDK antes do spawn e reabre depois). Isso reusa 100% da lógica de force-X
// existente no CLI, sem precisar duplicar o gating dentro do daemon.

const path  = require('path');
const { spawn } = require('child_process');
const config = require('../config/config.js');
const {
  out, log, warn, errMsg, loadState,
  acquireDaemonLock, releaseDaemonLock,
  getHttpRetryCount, isTransientNetworkError,
  markDaemonStart, markDaemonSuccess, isCrashStorm, initPeriodicEmails,
  shouldNotifyServerVersionUpdate, markServerVersionNotified,
  probeConnectivity, formatProbes,
} = require('../lib/utils.js');
const { loadActualAPI, shutdown, clearBudgetCache, _requestReinit } = require('../actual');
const { sendErrorAlert, buildServerVersionNotification } = require('../integrations/notify.js');
const { createLocaleContext } = require('../lib/i18n.js');

/** Alertas operacionais localizados sem mudar o gate de cada chamador. */
let _alertContextCache = null;
function _alertContext() {
  const locale = config.localization?.locale === 'en' ? 'en' : 'pt-BR';
  if (!_alertContextCache || _alertContextCache.locale !== locale) {
    _alertContextCache = { locale, context: createLocaleContext(locale) };
  }
  return _alertContextCache.context;
}
function _alertText(key, values) { return _alertContext().t('notifications:errors.' + key, values); }
async function _sendLocalizedAlert(titleKey, bodyKey, values = {}) {
  return sendErrorAlert(_alertText(titleKey, values), _alertText(bodyKey, values));
}
const { broadcastWebPush, isConfigured: webPushConfigured } = require('../integrations/webpush');
const { planNextWake, offlineRetryDelayMs, _nextWindow } = require('./scheduler.js');
const { sleepServingModules } = require('./module-wake.js');
const { loadModules, hasModuleCandidates } = require('../lib/modules.js');
const {
  readTrigger, markTriggerDone, watchTrigger,
} = require('./trigger.js');
const { setNextWake, setActualProbe, dataChanged, _assetToken } = require('./http.js');
const { serverBuild, appVersion } = require('../lib/server-build.js');
const { withSdkGate, tryAcquireSdk } = require('./sdk-gate.js');
const { refreshLastValidSnapshot } = require('./import-rules-snapshot-cache.js');
const { snapshotCacheDir } = require('../lib/backup.js');
const { isoDate } = require('../lib/dates.js');
const { expurgarAuditoria } = require('../actual/retencao-auditoria.js');
const {
  enqueueDailyAnalysis,
  runPendingAnalysisJob,
  hasPendingAnalysisJob,
  recoverImportRuleJobs,
} = require('./import-rules-worker.js');

const SYNC_JS_PATH = path.join(__dirname, '..', 'sync.js');
// Cinco conexões do Pluggy no teto de 240s (20 min) mais login, leituras e o
// resto do ciclo: o child standalone precisa sobrar além dos 30 min do runner.
const TRIGGER_CHILD_TIMEOUT_MS = 45 * 60 * 1000;
const TRIGGER_CHILD_TERMINATE_GRACE_MS = 5 * 1000;
// EX_TEMPFAIL. O unit tem `Restart=on-failure`: sair 0 encerra de vez, então o
// pedido de restart do auto-reparo do SDK precisa de código ≠ 0.
const EXIT_RESTART_REQUESTED = 75;

let _shuttingDown         = false;
let _inStartupRetry       = false; // true durante _loadActualAPIWithRetry(); bloqueia _interruptSleep()
let _lastOutOfSyncWakeup  = 0;    // epoch ms; evita tight loop por múltiplos out-of-sync consecutivos
// epoch ms do wake LEVE agendado, ou null. Guardar o horário (e não um booleano)
// é o que separa "dormi até a hora leve" de "fui acordado antes por
// out-of-sync/trigger" — o segundo caso precisa de tick completo.
let _plannedLightWakeAt   = null;
/** Um módulo atravessou a janela completa: o próximo tick a recupera. */
let _fullTickOwed         = false;
/** Houve `out-of-sync` desde o último tick; só pesa se um módulo rodar na espera. */
let _outOfSyncSinceTick   = false;
let _tickInProgress       = false; // true enquanto _tick() está rodando; consultado por daemon/http.js para rejeitar /api/download-budget
let _offlineStreak        = 0;    // ticks consecutivos pulados por falta de rede; dirige a escada de retry
let _retencaoAuditoriaDia = '';   // dia local em que o expurgo da auditoria já rodou neste processo
/** @type {Promise<any> | null} */
let _backgroundReinitPromise = null;
/** @type {{child: import('child_process').ChildProcess, promise: Promise<number>, settle: (code:number) => void} | null} */
let _activeTriggerChild = null;
/** @type {(() => void) | null} */
let _wakeFromSleep = null;

function _interruptSleep() {
  if (_wakeFromSleep) { _wakeFromSleep(); _wakeFromSleep = null; }
}

/** @returns {Promise<boolean>} `true` quando acordado antes da hora */
async function _sleepInterruptible(untilMs) {
  const delay = Math.max(0, untilMs - Date.now());
  if (delay === 0) return false;
  return new Promise(resolve => {
    const timer = setTimeout(() => { _wakeFromSleep = null; resolve(false); }, delay);
    _wakeFromSleep = () => { clearTimeout(timer); resolve(true); };
  });
}

/** Com configuração incompleta ou em crash storm, nenhum módulo é carregado nem roda. */
const NO_MODULES = { nextWakeAt: () => null, runDue: async () => false };

/** Carrega os módulos na primeira consulta fora do modo seguro. Sem módulo, não
 * lê o estado: as consultas ao banco são as mesmas de um daemon sem carregador.
 * @returns {() => import('./module-wake.js').ModuleHost} */
function _moduleHost() {
  let modules = null;
  const installed = hasModuleCandidates();
  return () => {
    if (!installed || modules?.modules.length === 0) return NO_MODULES;
    const safeMode = !_canRunQueuedAnalysis({
      setupNeeded: config.setupNeeded, crashStorm: isCrashStorm(),
    });
    if (safeMode) return NO_MODULES;
    modules ??= loadModules({ onWarning: warn });
    return modules;
  };
}

function _queueBackgroundReinit(reinit = _requestReinit) {
  if (_shuttingDown) return Promise.resolve();
  if (_backgroundReinitPromise) return _backgroundReinitPromise;
  /** @type {Promise<any>} */
  let pending;
  pending = withSdkGate(() => _shuttingDown ? undefined : reinit()).finally(() => {
    if (_backgroundReinitPromise === pending) _backgroundReinitPromise = null;
  });
  _backgroundReinitPromise = pending;
  return pending;
}

// ─── BACKGROUND SDK ERROR HANDLER ────────────────────────────────────────────
// O SDK do Actual Budget mantém um WebSocket de background que pode lançar
// SyncError: out-of-sync de forma assíncrona, fora de qualquer tick. Sem este
// handler o processo crasharia com unhandledRejection (exit 1) e o systemd
// reiniciaria — mas downloadBudget() falharia igualmente até o cache ser limpo.
//
// Solução: captura o erro, limpa o cache local, reseta o singleton do SDK e
// interrompe o sleep para que o próximo tick re-inicialize com dados frescos.
process.on('unhandledRejection', (reason) => {
  const isError = reason instanceof Error;
  const msg     = isError ? reason.message : String(reason);
  const reasonProp = isError ? (/** @type {any} */ (reason).reason ?? /** @type {any} */ (reason).type) : '';
  const name       = isError ? (reason.constructor?.name ?? '') : '';
  const fullStr    = String(reason);

  const display = msg || (fullStr !== 'Error' && fullStr !== '[object Object]' ? fullStr : '') || '(Error without message)';
  warn(`\n⚠️  SDK background error (unhandledRejection): ${display}`);
  if (name && name !== 'Error') warn(`    type=${name}`);
  if (reasonProp) warn(`    reason=${reasonProp}`);

  const isOutOfSync =
    (msg || '').includes('out-of-sync') ||
    (reasonProp || '').includes('out-of-sync') ||
    fullStr.includes('out-of-sync') ||
    name === 'SyncError';

  if (isOutOfSync) {
    warn('  🗑️  Limpando cache do orçamento — próximo tick re-sincroniza do zero.');
    _queueBackgroundReinit().catch(() => {}); // próxima loadActualAPI aguarda _reinitPromise
    _outOfSyncSinceTick = true;
    // Duas proteções contra tight loop:
    // 1. _inStartupRetry: não interrompe sleeps de retry do startup (evita exaurir retries em ~30s).
    // 2. Cooldown 30min: se o servidor AB permanecer quebrado, não acorda o daemon a cada
    //    evento — cada WebSocket recém-criado dispararia outro out-of-sync imediatamente.
    //    O daemon dorme até a próxima janela agendada; _lastOutOfSyncWakeup é zerado após
    //    tick bem-sucedido para responder rapidamente à primeira falha futura.
    if (!_inStartupRetry) {
      const now = Date.now();
      if (now - _lastOutOfSyncWakeup > 30 * 60 * 1000) {
        _lastOutOfSyncWakeup = now;
        _interruptSleep();
      }
    }
  }
});

// ─── TICK NORMAL ─────────────────────────────────────────────────────────────

/**
 * @param {{light?: boolean}} [opts] `light` roda só o bank sync do Actual +
 *   vínculo de autotransferência + Web Push (ver LIGHT_PHASES). Quem decide é o
 *   agendador, não a hora do relógio: retry, trigger e startup são sempre
 *   completos, senão um wake de recuperação viraria tick leve e adiaria e-mail.
 */
async function _tick(opts = {}) {
  if (_tickInProgress) {
    warn('⚠️  Tick já em andamento, pulando este iteração.');
    return;
  }
  _tickInProgress = true;
  const light = opts.light === true;
  try {
    const result = await withSdkGate(async () => {
      const pipeline = require('../orchestration/pipeline.js');
      log(`\n🔄 Daemon tick${light ? ' leve' : ''} @ ${new Date().toISOString()}`);
      const startTime = Date.now();
      /** @type {any} */
      // `sdkGateHeld`: o `withSdkGate` abaixo já é o dono da trava enquanto as
      // fases rodam; a fase do Mercado Livre não deve readquiri-la.
      const ctx        = { warnings: [], light, sdkGateHeld: true };
      const phaseTimes = /** @type {Record<string,string>} */ ({});
      const phases     = light ? pipeline.LIGHT_PHASES : pipeline.PHASES;

      await pipeline.runPhases(phases, ctx, phaseTimes);
      if (light) pipeline.doLightStructuredOutput(ctx);
      else pipeline.doStructuredOutput(ctx);

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      log(`✅ Tick${light ? ' leve' : ''} concluído em ${elapsed}s`);

      out(`METRIC:sync_duration_s:${elapsed}`);
      for (const phase of phases) out(`METRIC:phase:${phase.name}:${phaseTimes[phase.name] ?? '0.0'}s`);
      out(`METRIC:llm_tokens_in:${ctx.tokensIn ?? 0}`);
      out(`METRIC:llm_tokens_out:${ctx.tokensOut ?? 0}`);
      out(`METRIC:http_retries:${getHttpRetryCount()}`);
      out(`METRIC:ab_failures:${ctx.abFailed?.length ?? 0}`);
      out(`METRIC:pluggy_failures:${ctx.pluggyFailed?.length ?? 0}`);

      // O tick leve já mandou o Web Push dentro da própria fase. Estas duas
      // ficam de fora dele de propósito: `doNotifications` monta o alerta
      // acionável a partir do estado que só o tick completo computa e
      // `doErrorNotifications` compara fingerprints — sem eles, alertariam o
      // mesmo a cada hora. A janela cheia seguinte cobre os dois.
      if (light) return ctx;

      // Notificação é o último passo e não deve invalidar o tick: quando a rede
      // cai, o Pushover lança EAI_AGAIN e antes isso marcava como falho um tick
      // que já tinha feito todo o trabalho (e rodado os e-mails). Vale igual
      // para o Web Push, que sai pelo mesmo caminho de rede.
      try { await pipeline.doErrorNotifications(ctx); }
      catch (e) { warn(`⚠️  Notificações de erro falharam: ${errMsg(e)}`); }
      try { await pipeline.doNotifications(ctx); }
      catch (e) { warn(`⚠️  Notificações falharam: ${errMsg(e)}`); }
      return ctx;
    });
    // Gate já livre: renova o snapshot só depois de um tick que terminou.
    await _refreshImportRulesSnapshot();
    return result;
  } finally {
    _tickInProgress = false;
    // O tick mexeu no orçamento e nos stores: as respostas guardadas das telas
    // são recalculadas agora, para o próximo pedido já encontrá-las prontas.
    dataChanged().catch((e) => warn(`⚠️  Recálculo das telas falhou: ${errMsg(e)}`));
  }
}

// ─── PRÉ-CHECK DE REDE ───────────────────────────────────────────────────────
// Sem rede o tick não produz nada e custa caro: no apagão de 05–06/08 cada um
// pagava 3 launches de Chromium (Pluggy crítico), 152s de timeout do SDK e os
// retries de LLM/SMTP/Pushover para chegar em EAI_AGAIN em todos. O probe custa
// ~4s no pior caso. Ver lib/netcheck.js para por que a checagem é handshake TLS
// e não consulta DNS.
//
// O tick pulado NÃO pode envenenar estado: nada de fingerprint, markDayRun,
// gate de e-mail ou markPluggySyncFailure. Ele loga e dorme — a mesma regra que
// vale para as flags --force-*.
/**
 * @param {{internet:boolean, actualServer:boolean, probes:any[]}} verdict
 * @returns {Date} próximo wake curto
 */
function _markTickOffline(verdict) {
  _offlineStreak += 1;
  warn(`🔌 Sem rede — tick pulado (${_offlineStreak}ª vez seguida). ${formatProbes(verdict.probes)}`);
  out('STATUS:OFFLINE');
  out(`METRIC:offline_skip:${_offlineStreak}`);
  return new Date(Date.now() + offlineRetryDelayMs(_offlineStreak));
}

// ─── BACKUP DO ESTADO ────────────────────────────────────────────────────────

// Depois de um tick bom, uma vez por dia. Falha aqui não derruba o daemon: vira
// aviso no log, e o dia seguinte tenta de novo. O expurgo da auditoria roda
// logo depois e só quando o snapshot do dia está no disco: o backup é a cópia
// anterior ao expurgo, e sem ele nada é apagado.
async function _dailyBackup() {
  try {
    const snap = await snapshotCacheDir();
    if (snap) log(`💾 Backup do estado: ${snap.files.length} arquivo(s) em ${snap.dir}`);
    for (const aviso of snap?.avisos ?? []) warn(`⚠️  Backup do estado: ${aviso}`);
  } catch (e) {
    warn(`⚠️  Backup do estado falhou: ${errMsg(e)}`);
    return;
  }

  const dia = isoDate();
  if (_retencaoAuditoriaDia === dia) return;
  try {
    const resultado = expurgarAuditoria({ cacheDir: config.CACHE_DIR, agora: new Date(), dia });
    if (!resultado.executado) {
      warn(`⚠️  Retenção da auditoria não executada: ${resultado.motivo ?? 'sem motivo'}`);
      return;
    }
    _retencaoAuditoriaDia = dia;
    const diagnostico = resultado.diagnostico ?? { itens: 0, execucoes: 0 };
    const expurgados = resultado.expurgados ?? { eventos: 0, execucoes: 0, itens: 0, fechamentos: 0,
      revisoesOrcamento: 0 };
    log(`🧹 Retenção da auditoria: diagnósticos=${diagnostico.itens + diagnostico.execucoes}, `
      + `eventos=${expurgados.eventos}, execuções=${expurgados.execucoes}, `
      + `itens=${expurgados.itens}, fechamentos=${expurgados.fechamentos}, `
      + `revisões do orçamento=${expurgados.revisoesOrcamento}`);
  } catch (e) {
    warn(`⚠️  Retenção da auditoria falhou: ${errMsg(e)}`);
  }
}

// ─── PROCESSAMENTO DE TRIGGERS ───────────────────────────────────────────────

function _triggerToCliArgs(trigger) {
  if (trigger.type === 'force-sync') return ['--force'];
  if (trigger.type === 'monthly-email-of') {
    const m = String(trigger.args.month).padStart(2, '0');
    return [`--monthly-email-of=${trigger.args.year}-${m}`];
  }
  if (trigger.type === 'account-import') {
    return [`--import-account=${trigger.args.accountId}`];
  }
  return [`--${trigger.type}`];
}

function _delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function _terminateActiveTriggerChild(graceMs = TRIGGER_CHILD_TERMINATE_GRACE_MS) {
  const active = _activeTriggerChild;
  if (!active) return;
  try { active.child.kill('SIGTERM'); } catch {}
  await Promise.race([active.promise, _delay(graceMs)]);
  if (_activeTriggerChild !== active) return;
  try { active.child.kill('SIGKILL'); } catch {}
  active.settle(-1);
  await active.promise;
}

function _runTriggerChild(cliArgs, {
  timeoutMs = TRIGGER_CHILD_TIMEOUT_MS,
  terminateGraceMs = TRIGGER_CHILD_TERMINATE_GRACE_MS,
} = {}) {
  const child = spawn(process.execPath, [SYNC_JS_PATH, ...cliArgs, '--standalone'], {
    stdio: 'inherit',
    detached: false,
  });

  /** @type {(code:number) => void} */
  let resolveExit = () => {};
  let settled = false;
  let timeout;
  const promise = new Promise(resolve => { resolveExit = resolve; });
  const active = {
    child,
    promise,
    settle: (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (_activeTriggerChild === active) _activeTriggerChild = null;
      resolveExit(code);
    },
  };
  _activeTriggerChild = active;

  child.once('exit', code => active.settle(code ?? -1));
  child.once('error', e => {
    warn(`⚠️  Spawn falhou: ${errMsg(e)}`);
    active.settle(-1);
  });
  timeout = setTimeout(() => {
    warn(`⚠️  Trigger excedeu ${timeoutMs}ms — encerrando child standalone.`);
    _terminateActiveTriggerChild(terminateGraceMs).catch(() => active.settle(-1));
  }, timeoutMs);
  timeout.unref?.();
  return promise;
}

/** @returns {Promise<{exitCode?:number, startedAtMs:number}|void>} */
async function _processTrigger(trigger, childOptions = {}) {
  return withSdkGate(async () => {
    log(`🎯 Trigger recebido: ${trigger.type}`);
    const t0 = Date.now();
    /** @type {{status:'ok'|'error', exitCode?:number, durationMs:number, error?:string}} */
    let result;
    try {
      // Libera SDK — o child sync.js precisa abrir o mesmo dataDir.
      try { await shutdown(); }
      catch (e) { warn(`⚠️  Release SDK antes do trigger: ${errMsg(e)}`); }
      if (_shuttingDown) throw new Error('daemon em shutdown');

      const cliArgs = _triggerToCliArgs(trigger);
      const exitCode = await _runTriggerChild(cliArgs, childOptions);

      result = {
        status:     exitCode === 0 ? 'ok' : 'error',
        exitCode,
        durationMs: Date.now() - t0,
      };
    } catch (e) {
      result = { status: 'error', error: errMsg(e), durationMs: Date.now() - t0 };
    } finally {
      // Re-abre SDK para os próximos ticks normais.
      if (!_shuttingDown) {
        try { await loadActualAPI(); }
        catch (e) { warn(`⚠️  Re-init SDK após trigger: ${errMsg(e)}`); }
      }
    }

    markTriggerDone(trigger.id, result);
    log(`✅ Trigger ${trigger.type} → ${result.status} em ${result.durationMs}ms`);
    return { exitCode: result.exitCode, startedAtMs: t0 };
  });
}

// ─── STARTUP COM RETRY ───────────────────────────────────────────────────────
// Após reboot, o servidor do Actual Budget pode não estar pronto quando o
// daemon sobe. Retenta com backoff crescente antes de desistir e enviar alerta.

const _STARTUP_RETRY_DELAYS_S = [5, 10, 20, 40, 60];

async function _loadActualAPIWithRetry() {
  _inStartupRetry = true;
  let lastErr;
  try {
    const maxAttempts = _STARTUP_RETRY_DELAYS_S.length + 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await loadActualAPI();
        return;
      } catch (e) {
        lastErr = e;
        if (attempt === maxAttempts || _shuttingDown) break;
        const delaySec = _STARTUP_RETRY_DELAYS_S[attempt - 1];
        warn(`⚠️  loadActualAPI falhou (tentativa ${attempt}/${maxAttempts}): ${errMsg(e)}`);
        warn(`   ⏳ Retry em ${delaySec}s...`);
        await _sleepInterruptible(Date.now() + delaySec * 1000);
      }
    }
  } finally {
    _inStartupRetry = false;
  }
  throw lastErr;
}

/**
 * Guarda o snapshot da Automação para a página abrir durante o tick. Roda com o
 * gate livre (partida e fim do tick), nunca em paralelo com o tick.
 */
function _refreshImportRulesSnapshot() {
  return refreshLastValidSnapshot({
    read: require('../actual/import-rules/snapshot.js').readHistorySnapshot,
    tryAcquireSdk,
    loadActualAPI: () => require('../actual').loadActualAPI(),
    warn,
  });
}

function _initializeSdk(loadSdk = _loadActualAPIWithRetry) {
  return withSdkGate(loadSdk);
}

function _recoverSdkAfterTickFailure(isOutOfSync, {
  shutdownSdk = shutdown,
  clearCache = clearBudgetCache,
  loadSdk = loadActualAPI,
} = {}) {
  return withSdkGate(async () => {
    if (_shuttingDown) return;
    try { await shutdownSdk(); } catch {}
    if (_shuttingDown) return;
    if (isOutOfSync) {
      warn('  🗑️  Cache local limpo — SDK será re-inicializado no próximo tick.');
      clearCache();
      return;
    }
    await loadSdk();
  });
}

async function _processQueuedWork({
  readTriggerFn = readTrigger,
  processTriggerFn = _processTrigger,
  runPendingAnalysisJobFn = runPendingAnalysisJob,
  canRunAnalysis = true,
} = {}) {
  const trigger = readTriggerFn();
  if (trigger) {
    const outcome = await processTriggerFn(trigger);
    return { kind: 'trigger', trigger, outcome };
  }
  if (!canRunAnalysis) return { kind: null };
  const analysis = await runPendingAnalysisJobFn();
  if (analysis.handled) return { kind: 'analysis', result: analysis };
  return { kind: null };
}

function _canRunQueuedAnalysis({ setupNeeded, crashStorm }) {
  return !setupNeeded && !crashStorm;
}

function _shouldRunTickThisWake({ queuedKind = null, skipNextTick = false, setupNeeded = false, crashStorm = false }) {
  if (queuedKind === 'trigger' || queuedKind === 'analysis' || skipNextTick || setupNeeded) return false;
  return !crashStorm;
}

function _shouldRecheckPendingBeforeSleep({ handledAnalysis, analysisStatus = null, canRunAnalysis }) {
  if (!canRunAnalysis) return false;
  if (!handledAnalysis) return true;
  // A manual successor materialized at completeRun() needs another loop now,
  // but a persistence fallback must wait for the regular scheduler/restart.
  return !['retry_scheduled', 'persistence_deferred'].includes(analysisStatus);
}

// Web Push disparado uma vez no boot quando a publicação mudou desde o
// último boot que notificou — deploy ou rollback, com ou sem bump da versão.
// Restart do mesmo código é no-op pelo gate. Nunca custa o boot:
// não usa o SDK e qualquer falha é engolida. O primeiro boot num `state.json`
// limpo só registra a versão, sem notificar — nenhum "update" aconteceu.
async function _notifyServerVersionUpdate() {
  const version = appVersion();
  if (!webPushConfigured()) return;
  try {
    const context = createLocaleContext(config.localization.locale);
    const build = serverBuild(_assetToken());
    const previousVersion = loadState().lastServerVersionNotified;
    if (!shouldNotifyServerVersionUpdate(version, build)) {
      if (previousVersion == null) markServerVersionNotified(version, build);
      return;
    }
    const result = await broadcastWebPush(
      buildServerVersionNotification(version, { versionChanged: previousVersion !== version, context }),
      { more: count => context.t('notifications:newTxns.more', { count }) },
    );
    if (result.sent > 0) {
      try {
        require('../lib/notification-history.js').record({
          ...require('../lib/notification-events.js').versionEvent({ context, version, build }),
          channel: 'push',
        });
      } catch (e) { warn(`⚠️  histórico do sino (versão) indisponível: ${errMsg(e)}`); }
      log(`📲 Web Push de atualização enviado para ${result.sent} aparelho(s)`);
      markServerVersionNotified(version, build);
    } else {
      warn(`⚠️  Web Push de atualização sem entrega aceita (falhas: ${result.failed}, expirados: ${result.pruned}); tentará no próximo boot`);
    }
  } catch (e) {
    warn(`⚠️  Web Push de atualização falhou: ${errMsg(e)}`);
    // não marca: tenta de novo no próximo restart
  }
}

// `exitCode` existe para o auto-reparo do SDK pedir restart: o unit tem
// `Restart=on-failure`, então sair 0 encerra de vez. 75 é EX_TEMPFAIL — systemd
// religa em `RestartSec` (60s) e o processo novo carrega o SDK recém-instalado,
// que o processo atual não consegue enxergar (`require` já está em cache).
async function _shutdownDaemon(signal, {
  stopHttp = null,
  shutdownSdk = shutdown,
  releaseLock = releaseDaemonLock,
  exit = process.exit,
  exitCode = 0,
  childGraceMs = TRIGGER_CHILD_TERMINATE_GRACE_MS,
} = {}) {
  if (_shuttingDown) return;
  log(`\n👋 ${signal} recebido — encerrando daemon...`);
  _shuttingDown = true;
  _interruptSleep();
  try {
    if (stopHttp) try { await stopHttp(); } catch {}
    await _terminateActiveTriggerChild(childGraceMs);
    try { await withSdkGate(shutdownSdk); }
    catch (e) { warn(`shutdown SDK: ${errMsg(e)}`); }
  } finally {
    releaseLock();
    exit(exitCode);
  }
}

/**
 * Daemon da demonstração: mesma subida (lock, HTTP, SDK) e nenhum tick — sem
 * bank sync agendado, relatório, e-mail ou notificação. Os dados vêm do
 * semeador (`tools/demo/semear.js`), que o operador roda de novo uma vez por
 * dia. Fica separado de `runDaemon` porque o loop inteiro (smart sleep,
 * triggers, crash storm, retomada de análise) não existe aqui.
 */
async function runDemoDaemon() {
  log('🤖 Iniciando Actual+ em modo demonstração...');
  if (!acquireDaemonLock()) {
    warn('⚠️  Outro daemon já em execução. Saindo.');
    out('STATUS:LOCKED');
    process.exit(1);
  }
  markDaemonStart();
  const stopHttp = await require('./frontend-bootstrap.js').startFrontend();
  if (!stopHttp) {
    warn('⚠️  Sem frontend habilitado não há demonstração para servir — saindo.');
    releaseDaemonLock();
    process.exit(1);
  }
  process.on('SIGTERM', () => { _shutdownDaemon('SIGTERM', { stopHttp }); });
  process.on('SIGINT',  () => { _shutdownDaemon('SIGINT',  { stopHttp }); });
  log('🧪 Demonstração: tarefas agendadas desligadas (sync, e-mail, notificações).');
  out('STATUS:DEMO');
  // Orçamento semeado já existe (o compose só sobe depois do `semear`). Se o
  // servidor do Actual estiver fora do ar, tenta de novo sem derrubar as telas:
  // /api/health responde 503 com db=false até ele voltar.
  while (!_shuttingDown) {
    try {
      await _initializeSdk();
      break;
    } catch (e) {
      warn(`⚠️  SDK do Actual indisponível no demo: ${errMsg(e)} — nova tentativa em 60s.`);
      await new Promise(resolve => setTimeout(resolve, 60_000));
    }
  }
  await new Promise(() => {});
}

/** Análise pendente que pode rodar já, sem esperar o próximo wake agendado. */
function _hasRunnableAnalysis(state) {
  try {
    return _shouldRecheckPendingBeforeSleep(state) && hasPendingAnalysisJob();
  } catch (e) {
    warn(`⚠️  Consulta de análises pendentes falhou: ${errMsg(e)}`);
    return false;
  }
}

/**
 * Trigger ou `out-of-sync` chegados desde esta chamada: com um módulo rodando não
 * há sono para `_interruptSleep` encerrar.
 */
function _watchWakeRequests() {
  const outOfSyncSeen = _lastOutOfSyncWakeup;
  return () => Boolean(readTrigger()) || _lastOutOfSyncWakeup !== outOfSyncSeen;
}

/** O que encerra a espera depois de um módulo: parada, pedido de wake ou análise que pode rodar. */
function _pendingAfterModule(wakeRequested, { handledAnalysis, analysisStatus }) {
  return () => _shuttingDown || wakeRequested() || _hasRunnableAnalysis({ handledAnalysis, analysisStatus,
    canRunAnalysis: _canRunQueuedAnalysis({
      setupNeeded: config.setupNeeded, crashStorm: isCrashStorm(),
    }) });
}

/** Um módulo que segurou um tick leve além da janela completa não a faz sumir.
 * @param {{at: Date, light: boolean}|null} heldTick */
function _noteHeldLightTick(heldTick) {
  if (!heldTick?.light) return;
  if (_nextWindow(heldTick.at, config.daemon.syncWindows).getTime() <= Date.now()) {
    _fullTickOwed = true;
  }
}

/**
 * O tipo do tick foi decidido lá no agendamento, mas só vale se o daemon de fato
 * dormiu até o alvo: `_interruptSleep` (out-of-sync, trigger) acorda antes da
 * hora, e esse wake precisa ser completo. Um módulo rodando não é sono que se
 * interrompa: aí o `out-of-sync` é cobrado do tick pela marca.
 * @param {boolean} moduleRan um módulo rodou na espera deste tick
 * @returns {boolean} `true` para o tick leve
 */
function _consumeTickKind(moduleRan) {
  const owed = _fullTickOwed || (moduleRan && _outOfSyncSinceTick);
  const light = !owed
    && _plannedLightWakeAt !== null && Date.now() >= _plannedLightWakeAt - 60_000;
  _fullTickOwed = false;
  _outOfSyncSinceTick = false;
  _plannedLightWakeAt = null; // consome: qualquer wake seguinte é completo
  return light;
}

// ─── LOOP PRINCIPAL ──────────────────────────────────────────────────────────

/**
 * Mede a conectividade do tick e guarda o probe do servidor do Actual para o
 * Sobre, que mostra o tempo dele (Actual+ e Actual podem morar em máquinas
 * diferentes).
 */
async function _probeAndRecord() {
  const verdict = await probeConnectivity();
  setActualProbe(verdict.probes.find(p => p.name === 'actual'));
  return verdict;
}

function _startDaemonState() {
  // As janelas de importação e os períodos dos relatórios seguem Brasília.
  process.env.TZ = 'America/Sao_Paulo';
  markDaemonStart();
  if (!config.setupNeeded) initPeriodicEmails();
}

async function runDaemon() {
  log('🤖 Iniciando Actual+ daemon...');

  if (!acquireDaemonLock()) {
    warn('⚠️  Outro daemon já em execução. Saindo.');
    out('STATUS:LOCKED');
    process.exit(1);
  }

  _startDaemonState();
  try { require('../lib/state.js').purgeLegacyPluggySession(); }
  catch (e) { warn(`⚠️  Limpeza da sessão antiga do portal Pluggy falhou: ${errMsg(e)}`); }
  try {
    const recovered = recoverImportRuleJobs();
    if (recovered > 0) log(`♻️  ${recovered} análise(s) de regras recuperada(s) após restart`);
  } catch (e) {
    warn(`⚠️  Recuperação de análises de regras falhou: ${errMsg(e)}`);
  }

  // Sem credencial explícita, o primeiro login exige a troca da senha inicial aleatória.
  const _stopHttp = await require('./frontend-bootstrap.js').startFrontend();

  // Config inválida NÃO derruba o daemon: o servidor HTTP acima é a única forma
  // de consertá-la sem SSH, e ele já subiu. Os ticks ficam parados até a página
  // /configuracao gravar algo válido — `reloadParameters()` muta a config in
  // place, então o loop enxerga a mudança sem restart.
  //
  // A exceção é não haver UI para servir: aí não há config para rodar nem meio
  // de arrumá-la, e ficar de pé só produziria um log girando a cada tick.
  if (config.missingSecrets.length) {
    warn(`⚠️  Credenciais que o backup restaurado não trouxe: ${config.missingSecrets.join(', ')}. `
      + 'Preencha em Configuração (/configuracao).');
  }
  if (config.setupNeeded) {
    warn(`⚠️  Configuração incompleta (${config.configErrors.length} problema(s)):`);
    for (const erro of config.configErrors) warn(`   • ${erro.path ? `${erro.path}: ` : ''}${erro.message}`);
    if (!_stopHttp) {
      warn('   Sem frontend habilitado não há como corrigir — saindo.');
      // FRONTEND_* continua no .env de propósito: é a página que conserta o
      // resto, e nada de que ela precisa para subir pode morar no arquivo que
      // ela conserta.
      warn('   Habilite FRONTEND_ENABLE/FRONTEND_PASSWORD_HASH no .env (as duas seguem');
      warn('   sendo de bootstrap), ou rode `node scripts/migrate-env-to-parameters.js`');
      warn('   se está migrando do .env antigo.');
      releaseDaemonLock();
      process.exit(1);
    }
    warn('   Ticks pausados. Abra /configuracao para corrigir — não precisa reiniciar.');
    out('STATUS:SETUP_NEEDED');
  }

  process.on('SIGTERM', () => { _shutdownDaemon('SIGTERM', { stopHttp: _stopHttp }); });
  process.on('SIGINT',  () => { _shutdownDaemon('SIGINT',  { stopHttp: _stopHttp }); });

  // Em crash storm, pula inicialização pesada do SDK — evita acúmulo de mensagens
  // no sync log do Actual Budget durante loops de OOM. O storm se dissipa sozinho
  // após 30 min sem novos crashes; o SDK é inicializado no primeiro tick normal.
  const _startInStorm = isCrashStorm();
  if (_startInStorm) {
    const restarts = (loadState().lastRestarts ?? []).length;
    warn(`⚠️  Crash storm detectado (${restarts} restarts em 30min) — modo seguro ativo.`);
    warn('   Bank sync e Pluggy pulados até o storm dissipar (30 min sem crashes).');
    if (config.pushover.user && config.pushover.token) {
      try { await _sendLocalizedAlert('crashStorm.title', 'crashStorm.body', { count: restarts }); }
      catch {}
    }
  } else if (config.setupNeeded) {
    // Sem serverURL/senha o `init` do SDK falharia com um erro que não diz o
    // que está faltando. O primeiro tick após a config ficar válida inicializa.
    log('   SDK não inicializado enquanto a configuração estiver incompleta.');
  } else {
    // SDK fica vivo entre ticks. Falhas serão re-inicializadas no catch do loop.
    try {
      await _initializeSdk();
      await _refreshImportRulesSnapshot();
    } catch (e) {
      warn(`⚠️  loadActualAPI inicial falhou após todas as tentativas: ${errMsg(e)}`);
      // Rede fora do ar não é motivo para sair: o systemd reinicia, a inicialização
      // falha de novo e em 4 voltas o crash storm guard desliga os ticks — foi assim
      // que o apagão de 03/08 tirou o daemon do ar por horas. Segue vivo e tenta de
      // novo no próximo tick, que re-inicializa o SDK pelo catch do loop.
      if (isTransientNetworkError(e)) {
        warn('   Causa transitória de rede — daemon segue vivo e tenta no próximo tick.');
        out('METRIC:sdk_init_deferred:1');
      } else {
        if (!_shuttingDown) {
          try {
            if (config.pushover.user && config.pushover.token)
              await _sendLocalizedAlert('sdkInitFailed.title', 'sdkInitFailed.body', { error: errMsg(e) });
          } catch {}
        }
        releaseDaemonLock();
        process.exit(1);
      }
    }
  }

  const moduleHost = _moduleHost();
  moduleHost();
  const stopWatcher = watchTrigger(_interruptSleep);
  out('STATUS:DAEMON_STARTED');

  await _notifyServerVersionUpdate(); // acessório; a própria função engole falhas

  let _skipNextTick = false;
  /** @type {Date|null} */
  let offlineRetryAt = null;
  /** Prazo de um tick que um módulo atravessou: vale até ser atendido.
   * @type {{at: Date, light: boolean}|null} */
  let heldTick = null;
  while (!_shuttingDown) {
    let handledAnalysis = false;
    let analysisStatus = null;
    try {
      const crashStorm = isCrashStorm();
      const canRunAnalysis = _canRunQueuedAnalysis({ setupNeeded: config.setupNeeded, crashStorm });
      const queuedWork = await _processQueuedWork({ canRunAnalysis });
      if (queuedWork.kind === 'trigger') {
        _skipNextTick = true;
        // Re-loop imediatamente para processar triggers consecutivos sem esperar.
        continue;
      }
      handledAnalysis = queuedWork.kind === 'analysis';
      analysisStatus = queuedWork.result?.status ?? null;
      const overdue = heldTick !== null && Date.now() >= heldTick.at.getTime();
      const shouldRunTick = _shouldRunTickThisWake({
        queuedKind: queuedWork.kind,
        skipNextTick: _skipNextTick && !overdue,
        setupNeeded: config.setupNeeded,
        crashStorm,
      });
      if (_skipNextTick) _skipNextTick = false; // trigger/daily já drenado: vai ao scheduler sem tick
      _noteHeldLightTick(heldTick);
      const moduleRanInWait = heldTick !== null;
      if (shouldRunTick || config.setupNeeded || crashStorm) heldTick = null;
      if (!shouldRunTick && config.setupNeeded) {
        // Relido a cada volta, e não capturado antes do laço: a página
        // /configuracao muta a config in place, então isto vira false sozinho
        // assim que o usuário salvar algo válido — sem restart.
        out('STATUS:SETUP_NEEDED');
      } else if (!shouldRunTick && crashStorm) {
        const restarts = (loadState().lastRestarts ?? []).length;
        warn(`⚠️  Crash storm ativo (${restarts} restarts em 30min) — tick pulado.`);
        out('STATUS:STORM');
      } else if (shouldRunTick) {
        const netVerdict = await _probeAndRecord();
        if (!netVerdict.internet) {
          offlineRetryAt = _markTickOffline(netVerdict);
        } else {
          if (!netVerdict.actualServer) {
            warn(`⚠️  Servidor do Actual inalcançável no probe — bankSync deve falhar. ${formatProbes(netVerdict.probes)}`);
          }
          offlineRetryAt = null;
          _offlineStreak = 0;
          const ctx = await _tick({ light: _consumeTickKind(moduleRanInWait) });
          markDaemonSuccess();
          await _dailyBackup();
          _lastOutOfSyncWakeup = 0; // tick ok → próximo out-of-sync acorda imediatamente

          // O auto-reparo trocou o @actual-app/api em disco, mas o `require`
          // deste processo já está em cache: só um processo novo enxerga a
          // versão nova. Sai no fim do tick (o reparo roda antes do bank sync,
          // então nada fica pela metade) com código ≠ 0, porque o unit tem
          // `Restart=on-failure` e sair 0 encerraria de vez.
          if (ctx?.restartRequested) {
            log(`♻️  ${ctx.restartRequested.reason} — reiniciando o daemon`);
            await _shutdownDaemon('realinhamento do SDK', {
              stopHttp: _stopHttp, exitCode: EXIT_RESTART_REQUESTED,
            });
          }

          try {
            if (enqueueDailyAnalysis(ctx, new Date())) {
              _skipNextTick = true;
              continue;
            }
          } catch (e) {
            warn(`⚠️  Agendamento diário de análise de regras falhou: ${errMsg(e)}`);
          }
        }
      }
    } catch (e) {
      warn(`⚠️  Tick falhou: ${errMsg(e)}\n${e.stack || ''}`);
      out(`METRIC:tick_error:${errMsg(e)}`);

      const msg       = (e instanceof Error ? errMsg(e) : String(e)) ?? '';
      const reason    = (e instanceof Error ? /** @type {any} */ (e).reason : '') ?? '';
      const isOutOfSync =
        msg.includes('out-of-sync') ||
        (reason || '').includes('out-of-sync') ||
        String(e).includes('out-of-sync') ||
        (e.constructor?.name === 'SyncError');

      // Out-of-sync limpa o cache sem reabrir o WebSocket (evita tight loop).
      // Outros erros mantêm o SDK aquecido para o próximo tick.
      try { await _recoverSdkAfterTickFailure(isOutOfSync); }
      catch (initErr) { warn(`⚠️  Re-init SDK falhou: ${initErr.message}`); }
    }

    if (_shuttingDown) break;

    // Trigger escrito DURANTE o tick não acorda ninguém: watchTrigger chama
    // _interruptSleep(), que só tem efeito enquanto `_wakeFromSleep` existe —
    // e ele só existe dentro de _sleepInterruptible(). Chegando antes do sleep
    // começar, o aviso cai no vazio e o arquivo fica parado até o próximo wake
    // agendado (regressão observada: --force-big4-email disparado durante um tick de
    // 56s ficou 28min na fila, com o CLI já tendo respondido STATUS:QUEUED).
    // Reler aqui fecha a janela sem flag compartilhada — _interruptSleep também
    // serve ao caminho de out-of-sync, com cooldown próprio de 30min, e uma
    // flag sticky misturaria os dois motivos de acordar.
    if (readTrigger()) continue;
    const canRunAnalysisBeforeSleep = _canRunQueuedAnalysis({
      setupNeeded: config.setupNeeded,
      crashStorm: isCrashStorm(),
    });
    if (_hasRunnableAnalysis({ handledAnalysis, analysisStatus,
      canRunAnalysis: canRunAnalysisBeforeSleep })) {
      // O pedido chegou enquanto este wake ainda trabalhava. A análise roda
      // já na próxima volta, mas o tick recém-concluído não é repetido.
      _skipNextTick = true;
      continue;
    }

    const plano = heldTick ?? planNextWake(new Date(), {
      capMinutes: config.daemon.tickCapMinutes,
      minSeconds: config.daemon.tickMinSeconds,
      windows:      config.daemon.syncWindows,
      lightWindows: config.daemon.lightSyncWindows,
      offlineRetryAt,
    });
    const nextWake = plano.at;
    _plannedLightWakeAt = plano.light ? nextWake.getTime() : null;
    const sleepSec = Math.max(0, Math.round((nextWake.getTime() - Date.now()) / 1000));
    log(`💤 Próximo wake${plano.light ? ' (leve)' : ''} em ${sleepSec}s `
      + `(${nextWake.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })})`);
    out(`METRIC:next_wake:${nextWake.toISOString()}`);
    setNextWake(nextWake);

    const wakeRequested = _watchWakeRequests();
    const moduleRan = await sleepServingModules(plano, {
      host: moduleHost, sleep: _sleepInterruptible,
      interrupted: _pendingAfterModule(wakeRequested, { handledAnalysis, analysisStatus }),
    });
    if (moduleRan) heldTick = plano;
  }

  stopWatcher();
  releaseDaemonLock();
}

module.exports = {
  runDaemon,
  runDemoDaemon,
  _tick,
  _processTrigger,
  _initializeSdk,
  _refreshImportRulesSnapshot,
  _recoverSdkAfterTickFailure,
  _processQueuedWork,
  _canRunQueuedAnalysis,
  _shouldRunTickThisWake,
  _shouldRecheckPendingBeforeSleep,
  _queueBackgroundReinit,
  _notifyServerVersionUpdate,
  _shutdownDaemon,
  _tickInProgress:     () => _tickInProgress,
  _setTickInProgress:  (v) => { _tickInProgress = v; },
  _markTickOffline,
  _offlineStreak:      () => _offlineStreak,
  _setOfflineStreak:   (v) => { _offlineStreak = v; },
  // Exportados para teste: a perda de _interruptSleep() fora de um sleep é a
  // premissa que obriga o loop a reler o trigger antes de dormir.
  _interruptSleep,
  _sleepInterruptible,
};
