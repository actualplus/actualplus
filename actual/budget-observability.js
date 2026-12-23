'use strict';
// Métricas operacionais do contrato de orçamento. Este módulo é deliberadamente
// somente memória: não cria um segundo estado persistente nem escreve no budget.

const counters = {
  loads: 0,
  failures: 0,
  missingMonths: 0,
  reconciliationMismatch: 0,
  dailyBudgetUnavailable: {},
};

let lastSnapshot = {
  mode: null,
  loadedAt: null,
  durationMs: null,
  available: null,
  error: null,
};
let lastMode = null;
const loggedTransitions = new Set();

function recordBudgetLoad({ mode, loadedAt = null, durationMs, available, missingMonths = 0, error = null }) {
  counters.loads++;
  counters.missingMonths += missingMonths;
  lastSnapshot = {
    mode: mode || null,
    loadedAt: loadedAt || new Date().toISOString(),
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    available: available ?? null,
    error: error || null,
  };
}

function recordBudgetFailure(error, { mode = null, loadedAt = null, durationMs = null } = {}) {
  counters.failures++;
  lastSnapshot = {
    mode,
    loadedAt,
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    available: false,
    // Callers pass only a sanitized reason/message; never include a path or
    // response body here because diagnostics is shown to authenticated users.
    error: typeof error === 'string' ? error.slice(0, 160) : 'snapshot_error',
  };
}

function recordReconciliationMismatch(count = 0) {
  if (Number.isFinite(count) && count > 0) counters.reconciliationMismatch += count;
}

function recordDailyBudgetUnavailable(reason = 'unknown') {
  const key = typeof reason === 'string' && reason ? reason : 'unknown';
  counters.dailyBudgetUnavailable[key] = (counters.dailyBudgetUnavailable[key] || 0) + 1;
}

/** @param {string|null} mode @returns {{changed:boolean, previous:string|null, shouldLog:boolean}} */
function noteBudgetMode(mode) {
  const previous = lastMode;
  const changed = previous !== null && mode !== previous;
  const transition = changed ? `${previous}->${mode}` : null;
  const shouldLog = Boolean(transition && !loggedTransitions.has(transition));
  if (transition) loggedTransitions.add(transition);
  lastMode = mode || null;
  return { changed, previous, shouldLog };
}

function publicBudgetObservability() {
  const loadedAtMs = lastSnapshot.loadedAt ? Date.parse(lastSnapshot.loadedAt) : NaN;
  return {
    mode: lastSnapshot.mode,
    snapshot: {
      loadedAt: lastSnapshot.loadedAt,
      ageMs: Number.isFinite(loadedAtMs) ? Math.max(0, Date.now() - loadedAtMs) : null,
      durationMs: lastSnapshot.durationMs,
      available: lastSnapshot.available,
      error: lastSnapshot.error,
    },
    counters: {
      loads: counters.loads,
      failures: counters.failures,
      missingMonths: counters.missingMonths,
      reconciliationMismatch: counters.reconciliationMismatch,
      dailyBudgetUnavailable: { ...counters.dailyBudgetUnavailable },
    },
  };
}

function resetBudgetObservability() {
  counters.loads = 0;
  counters.failures = 0;
  counters.missingMonths = 0;
  counters.reconciliationMismatch = 0;
  counters.dailyBudgetUnavailable = {};
  lastSnapshot = { mode: null, loadedAt: null, durationMs: null, available: null, error: null };
  lastMode = null;
  loggedTransitions.clear();
}

module.exports = {
  recordBudgetLoad,
  recordBudgetFailure,
  recordReconciliationMismatch,
  recordDailyBudgetUnavailable,
  noteBudgetMode,
  publicBudgetObservability,
  resetBudgetObservability,
};
