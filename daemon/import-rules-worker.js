'use strict';
// @ts-check

const path = require('node:path');
const { errMsg, log, warn } = require('../lib/utils.js');
const { withSdkGate } = require('./sdk-gate.js');
const { invalidateSnapshotCache } = require('./import-rules-snapshot-cache.js');

/** @type {ReturnType<import('../actual/import-rules/store.js').createProposalStore> | null} */
let sharedStore = null;

function defaultStore() {
  if (!sharedStore) {
    const { createProposalStore } = require('../actual/import-rules/index.js');
    sharedStore = createProposalStore();
  }
  return sharedStore;
}

function defaultInterruptSleep() {
  // Lazy to keep daemon.js -> worker.js free of a module-load cycle.
  require('./daemon.js')._interruptSleep();
}

function localDayWindow(now) {
  const instant = new Date(now);
  if (!Number.isFinite(instant.getTime())) throw new Error('Invalid daily analysis date');
  const start = new Date(instant);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/**
 * @param {{store?: any, interruptSleep?: () => void}} [deps]
 */
function enqueueManualAnalysis({ store = defaultStore(), interruptSleep = defaultInterruptSleep } = {}) {
  const job = store.enqueueAnalysis({ source: 'manual', force: true });
  interruptSleep();
  return job;
}

/**
 * @param {{light?: boolean, abFailed?: Array<any>} | undefined | null} ctx
 * @param {Date} [now]
 * @param {{store?: any}} [deps]
 */
function enqueueDailyAnalysis(ctx, now = new Date(), { store = defaultStore() } = {}) {
  if (!ctx || ctx.light === true || !Array.isArray(ctx.abFailed) || ctx.abFailed.length > 0) return false;
  const { startIso, endIso } = localDayWindow(now);
  return Boolean(store.enqueueAnalysisInWindow({ source: 'daily', force: false }, startIso, endIso));
}

/** @param {{store?: any}} [deps] */
function hasPendingAnalysisJob({ store = defaultStore() } = {}) {
  return store.hasPendingAnalysisJob();
}

/** @param {{store?: any}} [deps] */
function recoverImportRuleJobs({ store = defaultStore() } = {}) {
  return store.recoverInterruptedJobs();
}

function defaultPruneBackups(store) {
  const config = require('../config/config.js');
  const { pruneApplicationBackups } = require('../actual/import-rules/backup.js');
  const { pruneOneOffBackups } = require('../scripts/one-off-safety.js');
  const backupDir = path.join(config.CACHE_DIR, 'backups');
  const applications = pruneApplicationBackups({ store, backupDir });
  return { files: applications.files + pruneOneOffBackups({ backupDir }).files };
}

// Retention rides on the analysis job: it already runs daily, off the sync
// path, and a failed prune must never fail the analysis.
function pruneAfterAnalysis(store, pruneBackups, warnFn) {
  try {
    const pruned = pruneBackups(store);
    if (pruned.files) log(`🧹 Automação: ${pruned.files} arquivo(s) de backup sem uso removido(s)`);
  } catch (error) {
    warnFn(`⚠️  Retenção de backups da Automação falhou: ${errMsg(error)}`);
  }
}

/**
 * Claims and handles at most one job while owning the process-wide SDK gate.
 * Analyzer errors are operational state of this subsystem, never tick errors.
 *
 * @param {{
 *   store?: any,
 *   withGate?: typeof withSdkGate,
 *   loadApi?: () => Promise<any>,
 *   runAnalysis?: (options:any) => Promise<any>,
 *   pruneBackups?: (store:any) => {files: number},
 *   warnFn?: (message:string) => void,
 * }} [deps]
 */
async function runPendingAnalysisJob(deps = {}) {
  /** @type {any} */
  let job = null;
  /** @type {any} */
  let store;
  /** @type {(message:string) => void} */
  let warnFn = warn;
  const safeWarn = message => {
    try { warnFn(message); } catch { /* logging cannot fail the daemon */ }
  };
  const handledFailure = error => {
    const message = errMsg(error);
    if (job) {
      try {
        store.failAnalysisJob(job.id, message);
      } catch (persistError) {
        const persistMessage = errMsg(persistError);
        safeWarn(`⚠️  Persistência da falha de análise falhou: ${persistMessage}`);
        try {
          const recovered = store.recoverInterruptedJobs();
          if (recovered > 0) {
            safeWarn(`⚠️  Job de análise recuperado para retry após falha de persistência (${recovered}).`);
            safeWarn(`⚠️  Análise de regras falhou: ${message}`);
            return { handled: true, status: 'retry_scheduled' };
          }
          safeWarn('⚠️  Recovery não encontrou job running; estado da análise será reavaliado no próximo restart.');
          safeWarn(`⚠️  Análise de regras falhou: ${message}`);
          return { handled: true, status: 'persistence_deferred' };
        } catch (recoveryError) {
          safeWarn(`⚠️  Recovery da análise também falhou: ${errMsg(recoveryError)}; retry será retomado no próximo restart.`);
          safeWarn(`⚠️  Análise de regras falhou: ${message}`);
          return { handled: true, status: 'persistence_deferred' };
        }
      }
    }
    safeWarn(`⚠️  Análise de regras falhou: ${message}`);
    return { handled: true, status: 'failed' };
  };
  try {
    // Resolve every sidecar dependency inside the containment boundary: a
    // locked/corrupt sidecar must not turn into a daemon tick failure.
    warnFn = deps.warnFn ?? warn;
    store = deps.store ?? defaultStore();
    const withGate = deps.withGate ?? withSdkGate;
    const loadApi = deps.loadApi ?? (() => require('../actual').loadActualAPI());
    const runAnalysis = deps.runAnalysis ?? (options => require('../actual/import-rules/index.js').runImportRuleAnalysis(options));
    return await withGate(async () => {
      try {
        job = store.claimAnalysisJob();
        if (!job) return { handled: false };
        const api = await loadApi();
        let result;
        try {
          result = await runAnalysis({ store, api, job, now: new Date() });
        } finally {
          // O merge pode ter sido gravado mesmo se a conclusão do job falhar.
          if (result?.status !== 'unchanged') invalidateSnapshotCache();
        }
        pruneAfterAnalysis(store, deps.pruneBackups ?? defaultPruneBackups, safeWarn);
        return { handled: true, status: result.status };
      } catch (error) {
        return handledFailure(error);
      }
    });
  } catch (error) {
    return handledFailure(error);
  }
}

module.exports = {
  enqueueManualAnalysis,
  enqueueDailyAnalysis,
  runPendingAnalysisJob,
  hasPendingAnalysisJob,
  recoverImportRuleJobs,
};
