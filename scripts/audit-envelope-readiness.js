'use strict';
// Auditor read-only do suporte Envelope. Não chama loadActualAPI/downloadBudget
// e abre o SQLite em modo readonly: pode ser executado sobre uma cópia sem
// alterar o budget nem o cache do SDK.

const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { findBudgetDbPath } = require('../actual/db.js');
const { BUDGET_TABLES, readBudgetMode } = require('../actual/budget-semantics.js');
const { isUSDAccount, loadState } = require('../lib/utils.js');

const TABLES = Object.freeze({ tracking: BUDGET_TABLES.tracking, envelope: BUDGET_TABLES.envelope });

function _hasTable(db, name) {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  ).get(name));
}

function _monthLabel(raw) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 100001 && value <= 999912
    ? `${String(value).slice(0, 4)}-${String(value).slice(4).padStart(2, '0')}`
    : null;
}

function _tableStats(db, table) {
  if (!_hasTable(db, table)) return { exists: false, rows: 0, months: 0, firstMonth: null, lastMonth: null };
  const row = db.prepare(`SELECT COUNT(*) AS rows, COUNT(DISTINCT month) AS months,
    MIN(month) AS firstMonth, MAX(month) AS lastMonth FROM ${table}`).get();
  return {
    exists: true,
    rows: row.rows,
    months: row.months,
    firstMonth: _monthLabel(row.firstMonth),
    lastMonth: _monthLabel(row.lastMonth),
  };
}

function _futureTableStats(db, table, now = new Date()) {
  if (!_hasTable(db, table)) return { rows: 0, months: 0, firstMonth: null, lastMonth: null };
  const currentMonth = now.getFullYear() * 100 + now.getMonth() + 1;
  const row = db.prepare(`SELECT COUNT(*) AS rows, COUNT(DISTINCT month) AS months,
    MIN(month) AS firstMonth, MAX(month) AS lastMonth FROM ${table} WHERE month >= ?`).get(currentMonth);
  return {
    rows: row.rows,
    months: row.months,
    firstMonth: _monthLabel(row.firstMonth),
    lastMonth: _monthLabel(row.lastMonth),
  };
}

function _readState() {
  try { return loadState(); } catch { return {}; }
}

function _accountAudit(db) {
  const rows = db.prepare(`
    SELECT a.id, a.name, a.offbudget,
      COALESCE(SUM(CASE WHEN t.tombstone=0 AND (t.isParent IS NULL OR t.isParent=0)
                        THEN t.amount ELSE 0 END), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t ON t.acct=a.id
    WHERE a.tombstone=0 AND a.closed=0
    GROUP BY a.id
  `).all();
  const onBudget = rows.filter(row => !row.offbudget);
  const configured = config.actualBudget;
  const roleById = new Map((configured.accounts || []).map(account => [account.id, account.papel || 'corrente']));
  const namedRoles = new Map([
    ...(configured.creditCardAccounts || []).map(name => [String(name).toLowerCase(), 'cartao']),
    ...(configured.loanAccounts || []).map(name => [String(name).toLowerCase(), 'emprestimo']),
  ]);
  const roleOf = row => roleById.get(row.id) || namedRoles.get(String(row.name).toLowerCase()) || null;
  const negative = onBudget.filter(row => row.balance < 0);
  const unconfiguredDebt = negative.filter(row => !roleOf(row));
  const byRole = {};
  for (const row of onBudget) {
    const role = roleOf(row) || 'corrente';
    byRole[role] = (byRole[role] || 0) + row.balance;
  }
  return {
    onBudget: { count: onBudget.length, balanceByRole: byRole },
    negativeAccounts: {
      count: negative.length,
      total: negative.reduce((sum, row) => sum + row.balance, 0),
    },
    onBudgetUsd: { count: onBudget.filter(row => isUSDAccount(row.name)).length },
    unconfiguredDebt: {
      count: unconfiguredDebt.length,
      total: unconfiguredDebt.reduce((sum, row) => sum + row.balance, 0),
    },
  };
}

function _dailyPoolAudit(db) {
  const configured = config.actualBudget.envelopeDailyCategories || [];
  if (!_hasTable(db, 'categories')) return { configured: configured.length, missing: configured.length };
  const ids = new Set(db.prepare('SELECT id FROM categories WHERE tombstone=0').all().map(row => row.id));
  const missing = configured.filter(item => !ids.has(typeof item === 'string' ? item : item?.id));
  return { configured: configured.length, missing: missing.length };
}

function _unavailableChecks(mode, budgetStats, accounts, dailyPool, state) {
  const blockers = [];
  if (!budgetStats[mode].exists) blockers.push('selected_budget_table_missing');
  if (mode === 'envelope' && budgetStats.envelope.months === 0) blockers.push('no_envelope_snapshot_rows');
  if (mode === 'envelope' && dailyPool.missing > 0) blockers.push('envelope_pool_category_missing');
  if (mode === 'envelope' && accounts.unconfiguredDebt.count > 0) {
    blockers.push('unconfigured_on_budget_debt');
  }
  if (accounts.onBudgetUsd.count > 0) blockers.push('mixed_currency_on_budget');
  if ((state.sdkCompat?.mismatch ?? false) === true) blockers.push('sdk_server_version_mismatch');
  return blockers;
}

/**
 * @param {{dbPath?: string, state?: object}} [options]
 * @returns {object}
 */
function auditEnvelopeReadiness({ dbPath, state = _readState() } = {}) {
  const resolvedPath = dbPath || findBudgetDbPath();
  const db = new Database(resolvedPath, { readonly: true });
  try {
    const mode = readBudgetMode(db);
    const budgetStats = {
      tracking: _tableStats(db, TABLES.tracking),
      envelope: _tableStats(db, TABLES.envelope),
    };
    const accounts = _accountAudit(db);
    const dailyPool = _dailyPoolAudit(db);
    const blockers = _unavailableChecks(mode, budgetStats, accounts, dailyPool, state);
    const trackingFuture = _futureTableStats(db, TABLES.tracking);
    const inactiveTrackingPlan = mode === 'envelope' && trackingFuture.rows > 0
      ? {
        preserved: true,
        ...trackingFuture,
        reason: 'tracking_plan_inactive_in_envelope',
      } : null;
    return {
      ok: blockers.length === 0,
      source: 'sqlite-readonly',
      mode,
      budgetTables: budgetStats,
      inactiveTrackingPlan,
      snapshots: {
        source: 'selected budget table; SDK snapshot fields are not downloaded',
        availableMonths: budgetStats[mode].months,
        firstMonth: budgetStats[mode].firstMonth,
        lastMonth: budgetStats[mode].lastMonth,
        toBudget: { available: false, reason: 'requires_loaded_sdk_snapshot' },
        negativeEnvelopes: { available: false, reason: 'requires_loaded_sdk_snapshot' },
      },
      position: accounts.onBudget,
      negativeAccounts: accounts.negativeAccounts,
      onBudgetUsd: accounts.onBudgetUsd,
      unconfiguredDebt: accounts.unconfiguredDebt,
      dailyPool,
      schedules: { available: false, reason: 'not read from SDK; no API download performed' },
      sdkCompatibility: {
        known: state.sdkCompat != null,
        compatible: state.sdkCompat ? !state.sdkCompat.mismatch : null,
        apiVersion: state.sdkCompat?.apiVersion || null,
        serverVersion: state.sdkCompat?.serverVersion || null,
      },
      estimatedUnavailableBlocks: {
        dashboardDailyBudget: mode === 'envelope' && dailyPool.missing > 0 ? 'envelope_pool_category_missing' : null,
        historicalFunding: mode === 'envelope' && budgetStats.envelope.months === 0 ? 'no_envelope_snapshot_rows' : null,
        fundingGaps: mode === 'envelope' ? 'requires_loaded_sdk_snapshot' : null,
      },
      blockers,
    };
  } finally { db.close(); }
}

function _human(result) {
  const status = result.ok ? 'PRONTO' : 'BLOQUEADO';
  const lines = [
    `Envelope readiness: ${status}`,
    `Modo atual: ${result.mode}`,
    `Tabelas: Tracking ${result.budgetTables.tracking.rows} linhas/${result.budgetTables.tracking.months} meses; Envelope ${result.budgetTables.envelope.rows} linhas/${result.budgetTables.envelope.months} meses`,
    `Posição on-budget: ${result.position.count} contas; USD on-budget: ${result.onBudgetUsd.count}; negativas: ${result.negativeAccounts.count}`,
    `Pool diário: ${result.dailyPool.configured} configuradas; ausentes: ${result.dailyPool.missing}`,
    `Snapshots: ${result.snapshots.availableMonths} meses na tabela selecionada; To Budget/negativos: somente com snapshot SDK carregado`,
  ];
  if (result.inactiveTrackingPlan) {
    lines.push(`Plano Tracking preservado e inativo: ${result.inactiveTrackingPlan.firstMonth}–${result.inactiveTrackingPlan.lastMonth} (${result.inactiveTrackingPlan.months} meses)`);
  }
  if (result.blockers.length) lines.push(`Bloqueadores: ${result.blockers.join(', ')}`);
  return lines.join('\n');
}

if (require.main === module) {
  try {
    const result = auditEnvelopeReadiness();
    process.stdout.write(process.argv.includes('--json')
      ? `${JSON.stringify(result, null, 2)}\n`
      : `${_human(result)}\n`);
    process.exitCode = result.ok ? 0 : 2;
  } catch {
    const result = { ok: false, source: 'sqlite-readonly', error: 'budget_database_unavailable' };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = 2;
  }
}

module.exports = { auditEnvelopeReadiness, _human };
