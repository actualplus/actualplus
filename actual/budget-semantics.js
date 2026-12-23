'use strict';
// @ts-check
// Fronteira única entre o modelo de orçamento do Actual e o domínio do
// ActualPlus. Esta primeira versão é deliberadamente pequena: ela detecta o
// modo, lê as tabelas com uma allowlist e transforma o retorno do SDK em um
// snapshot estável. As superfícies de produto serão migradas nas PRs seguintes.

const { withDb } = require('./db.js');
const { loadActualAPI, getVerbose } = require('./sdk.js');
const { log, suppressConsole, restoreConsole, errMsg } = require('../lib/utils.js');
const observability = require('./budget-observability.js');

/** @typedef {'tracking'|'envelope'} BudgetMode */

const BUDGET_TABLES = Object.freeze({
  tracking: 'reflect_budgets',
  envelope: 'zero_budgets',
});

/**
 * Build the single income contract consumed by reports and orchestration.
 * `scheduled` must contain only pending schedules; callers are responsible for
 * obtaining that list from the current month window.
 *
 * @param {{mode?: BudgetMode, received?: number, scheduled?: number,
 *   budgeted?: number, partial?: boolean, categories?: any[]}} [input]
 * @returns {IncomeExpectation}
 */
function buildIncomeExpectation({
  mode = 'tracking',
  received = 0,
  scheduled = 0,
  budgeted = 0,
  partial = false,
  categories = [],
} = {}) {
  if (mode !== 'tracking' && mode !== 'envelope') throw new UnsupportedBudgetModeError(mode);
  const safe = value => Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
  const actual = safe(received);
  const pending = safe(scheduled);
  const plan = safe(budgeted);
  const partialMonth = Boolean(partial);
  const receivedPlusSchedules = actual + pending;
  const expected = mode === 'envelope'
    ? (partialMonth ? receivedPlusSchedules : actual)
    : (partialMonth ? Math.max(plan, receivedPlusSchedules) : actual);

  // The source describes the evidence behind `expected`, not merely that the
  // month is current. A current month without a pending schedule is observed
  // income, even in Tracking.
  /** @type {IncomeExpectation['source']} */
  let source = 'received-only';
  if (partialMonth && mode === 'tracking' && plan > actual && plan >= receivedPlusSchedules) {
    source = 'tracking-budget';
  } else if (partialMonth && pending > 0 && expected === receivedPlusSchedules) {
    source = 'received-plus-schedules';
  }
  /** @type {IncomeExpectation['confidence']} */
  const confidence = source === 'tracking-budget'
    ? 'planned'
    : source === 'received-plus-schedules' ? 'committed' : 'observed';
  return Object.freeze({
    mode,
    received: actual,
    expected,
    remaining: Math.max(0, expected - actual),
    source,
    confidence,
    partial: partialMonth,
    categories: Object.freeze(Array.isArray(categories) ? categories.slice() : []),
  });
}

class UnsupportedBudgetModeError extends Error {
  /** @param {unknown} value */
  constructor(value) {
    super(`Unsupported Actual Budget mode: ${String(value)}`);
    this.name = 'UnsupportedBudgetModeError';
    this.value = value;
  }
}

class BudgetSnapshotError extends Error {
  /** @param {string} reason @param {string} [month] @param {string} [field] */
  constructor(reason, month, field) {
    const suffix = [month && ` month=${month}`, field && ` field=${field}`].filter(Boolean).join('');
    super(`Invalid Actual Budget snapshot${suffix}: ${reason}`);
    this.name = 'BudgetSnapshotError';
    this.reason = reason;
    this.month = month || null;
    this.field = field || null;
  }
}

class BudgetModeChangedDuringLoadError extends Error {
  constructor() {
    super('Actual Budget mode changed more than once while loading a snapshot');
    this.name = 'BudgetModeChangedDuringLoadError';
  }
}

function _withDb(fn, db) {
  return db ? fn(db) : withDb(fn);
}

/**
 * Read the Actual preference. A missing preference is the official Actual
 * default: envelope. Legacy exports used `report`, which is Tracking.
 *
 * @param {any} [db]
 * @returns {BudgetMode}
 */
function readBudgetMode(db) {
  return _withDb(handle => {
    let row;
    try {
      row = handle.prepare("SELECT value FROM preferences WHERE id = 'budgetType'").get();
    } catch (error) {
      // Very old fixtures/exports can lack preferences altogether. Treat that
      // exactly like a missing preference, while still surfacing other DB
      // failures to the caller.
      if (!/no such table: preferences/i.test(errMsg(error) || String(error))) throw error;
      row = undefined;
    }
    const value = row?.value == null || row.value === '' ? 'envelope' : row.value;
    if (value === 'report') return 'tracking';
    if (value !== 'tracking' && value !== 'envelope') throw new UnsupportedBudgetModeError(value);
    return value;
  }, db);
}

/** @param {unknown} mode @returns {'reflect_budgets'|'zero_budgets'} */
function budgetTableForMode(mode) {
  if (mode !== 'tracking' && mode !== 'envelope') throw new UnsupportedBudgetModeError(mode);
  return BUDGET_TABLES[mode];
}

/**
 * Recognize the shape of old fixture/export databases that predate the
 * budgetType preference. This compatibility decision belongs here with the
 * table allowlist; report builders must not know either physical table name.
 *
 * @param {any} db
 * @returns {boolean}
 */
function isLegacyTrackingDatabase(db) {
  return _withDb(handle => {
    const hasTable = table => Boolean(handle.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
    ).get(table));
    return !hasTable('preferences') && hasTable('reflect_budgets') && !hasTable('zero_budgets');
  }, db);
}

/**
 * Primeiro mês com orçado Envelope de verdade (`actual.envelopeDesde`), ou ''.
 * Lido a cada chamada: a Configuração recarrega a config sem reiniciar.
 * @returns {string}
 */
function _envelopeStartMonth() {
  return require('../config/config.js').actualBudget.envelopeStartMonth || '';
}

/**
 * Início da leitura de alocações Envelope: antes da fronteira não há orçado.
 * @param {number} start @param {unknown} mode @param {string} envelopeStart
 */
function _allocationStart(start, mode, envelopeStart) {
  if (mode !== 'envelope' || !envelopeStart) return start;
  return Math.max(start, _monthInt(envelopeStart));
}

function _monthInt(month) {
  if (typeof month === 'number' && Number.isInteger(month) && /^\d{6}$/.test(String(month))) return month;
  if (typeof month === 'string' && /^\d{4}-\d{2}$/.test(month)) return Number(month.replace('-', ''));
  throw new TypeError(`Invalid budget month: ${String(month)}`);
}

/**
 * Último mês com valor orçado diferente de zero em categoria viva, no modo do
 * orçamento — até onde o usuário já planejou. É teto de navegação, não leitura
 * de plano: sem a tabela do modo (exportação antiga) não há teto, e a resposta é
 * `null` em vez de erro.
 *
 * @param {any} [db]
 * @returns {string|null} YYYY-MM
 */
function readLatestBudgetMonth(db) {
  return _withDb(handle => {
    const table = budgetTableForMode(readBudgetMode(handle));
    let row;
    try {
      row = handle.prepare(`
        SELECT MAX(b.month) AS month
        FROM ${table} b
        JOIN categories c ON c.id = b.category AND c.tombstone = 0
        WHERE b.amount != 0
      `).get();
    } catch (error) {
      if (!/no such table/i.test(errMsg(error) || String(error))) throw error;
      return null;
    }
    if (!row || row.month == null) return null;
    const text = String(row.month);
    return `${text.slice(0, 4)}-${text.slice(4, 6)}`;
  }, db);
}

/**
 * Read raw budget rows. The table name is selected exclusively through the
 * allowlist above; callers cannot inject an identifier into this query.
 *
 * @param {any} db
 * @param {unknown} mode
 * @param {string|number} startMonth
 * @param {string|number} [endMonth]
 */
function readRawAllocations(db, mode, startMonth, endMonth = startMonth,
  { envelopeStart = _envelopeStartMonth() } = {}) {
  const table = budgetTableForMode(mode);
  const start = _allocationStart(_monthInt(startMonth), mode, envelopeStart);
  const end = _monthInt(endMonth);
  const rows = _withDb(handle => {
    try {
      return handle.prepare(`SELECT * FROM ${table} WHERE month >= ? AND month <= ? ORDER BY month, category`).all(start, end);
    } catch (error) {
      // Incomplete pre-26 exports used by older integrations may have
      // reflect_budgets but no preferences/zero_budgets yet. Keep those
      // fixtures readable without changing the official default when the
      // preferences table exists: a real Envelope file still fails closed if
      // its selected table is absent.
      const legacyShape = table === 'zero_budgets'
        && /no such table: zero_budgets/i.test(errMsg(error) || String(error))
        && !handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='preferences'").get()
        && handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='reflect_budgets'").get();
      if (!legacyShape) throw error;
      return handle.prepare('SELECT * FROM reflect_budgets WHERE month >= ? AND month <= ? ORDER BY month, category').all(start, end);
    }
  }, db);
  return rows
    .map(row => ({
      id: row.id,
      month: row.month,
      category: row.category,
      amount: row.amount,
      carryover: row.carryover ?? null,
      goal: row.goal ?? null,
      long_goal: row.long_goal ?? null,
    }));
}

/**
 * Read allocation-table coverage without leaking physical table names outside
 * this boundary. Missing non-selected tables are a valid result: Envelope can
 * run without a legacy Tracking table and vice versa.
 *
 * @param {any} db
 * @param {unknown} mode
 * @param {string|number} startMonth
 * @param {string|number} [endMonth]
 * @returns {{exists:boolean, rows:number, months:number, firstMonth:number|null, lastMonth:number|null}}
 */
function readAllocationStats(db, mode, startMonth, endMonth = startMonth,
  { envelopeStart = _envelopeStartMonth() } = {}) {
  const table = budgetTableForMode(mode);
  const start = _allocationStart(_monthInt(startMonth), mode, envelopeStart);
  const end = _monthInt(endMonth);
  return _withDb(handle => {
    const exists = Boolean(handle.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
    ).get(table));
    if (!exists) return { exists: false, rows: 0, months: 0, firstMonth: null, lastMonth: null };
    const row = handle.prepare(`
      SELECT COUNT(*) AS rows, COUNT(DISTINCT month) AS months,
             MIN(month) AS firstMonth, MAX(month) AS lastMonth
      FROM ${table}
      WHERE month >= ? AND month <= ?
    `).get(start, end);
    return {
      exists: true,
      rows: row.rows,
      months: row.months,
      firstMonth: row.firstMonth ?? null,
      lastMonth: row.lastMonth ?? null,
    };
  }, db);
}

function _isMonthKey(value) {
  return typeof value === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
}

function _requireInteger(object, key, month, path = key) {
  if (!Object.prototype.hasOwnProperty.call(object, key)
      || typeof object[key] !== 'number'
      || !Number.isFinite(object[key])
      || !Number.isInteger(object[key])) {
    throw new BudgetSnapshotError('required field is not an integer amount', month, path);
  }
  return object[key];
}

function _requireBoolean(object, key, month, path = key) {
  if (!Object.prototype.hasOwnProperty.call(object, key) || typeof object[key] !== 'boolean') {
    throw new BudgetSnapshotError('required field is not boolean', month, path);
  }
  return object[key];
}

function _requireText(object, key, month, path = key) {
  if (!Object.prototype.hasOwnProperty.call(object, key)
      || typeof object[key] !== 'string'
      || object[key].length === 0) {
    throw new BudgetSnapshotError('required field is not a non-empty string', month, path);
  }
  return object[key];
}

function _requireObject(value, month, reason) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BudgetSnapshotError(reason, month);
  }
  return value;
}

function _validateCategory(category, group, mode, month, categoryIds) {
  _requireObject(category, month, 'category is not an object');
  const categoryPath = `categoryGroups.${group.id}.categories`;
  const id = _requireText(category, 'id', month, `${categoryPath}.id`);
  _requireText(category, 'name', month, `${categoryPath}.${id}.name`);
  _requireBoolean(category, 'hidden', month, `${categoryPath}.${id}.hidden`);
  if (categoryIds.has(id)) throw new BudgetSnapshotError('duplicate category id', month, id);
  categoryIds.add(id);
  if (Object.prototype.hasOwnProperty.call(category, 'is_income')
      && typeof category.is_income !== 'boolean') {
    throw new BudgetSnapshotError('category is_income is not boolean', month, id);
  }
  if (Object.prototype.hasOwnProperty.call(category, 'group_id')
      && (typeof category.group_id !== 'string' || category.group_id !== group.id)) {
    throw new BudgetSnapshotError('category group_id does not match its group', month, id);
  }

  const isIncome = group.is_income;
  if (isIncome && mode === 'envelope') {
    _requireInteger(category, 'received', month, `${id}.received`);
    return;
  }
  if (isIncome) {
    _requireInteger(category, 'budgeted', month, `${id}.budgeted`);
    _requireInteger(category, 'received', month, `${id}.received`);
    _requireInteger(category, 'balance', month, `${id}.balance`);
  } else {
    _requireInteger(category, 'budgeted', month, `${id}.budgeted`);
    _requireInteger(category, 'spent', month, `${id}.spent`);
    _requireInteger(category, 'balance', month, `${id}.balance`);
  }
  _requireBoolean(category, 'carryover', month, `${id}.carryover`);
}

/**
 * Validate the public object returned by getBudgetMonth(). It intentionally
 * rejects undefined/null mandatory values instead of coercing them to zero.
 * IDs and names are taken from this external SDK model; categories are never
 * reconstructed by name or by array position.
 *
 * @param {any} raw
 * @param {string} [expectedMonth]
 * @param {BudgetMode} [mode='envelope']
 * @returns {true}
 */
function validateActualBudgetMonth(raw, expectedMonth, mode = 'envelope') {
  budgetTableForMode(mode);
  _requireObject(raw, expectedMonth, 'SDK returned an empty/non-object payload');
  const month = _requireText(raw, 'month', expectedMonth, 'month');
  if (!_isMonthKey(month)) throw new BudgetSnapshotError('month is not YYYY-MM', month, 'month');
  if (expectedMonth != null && String(expectedMonth) !== month) {
    throw new BudgetSnapshotError('snapshot month differs from requested month', month, 'month');
  }

  const totalFields = ['totalIncome', 'totalSpent', 'totalBalance'];
  if (mode === 'tracking') totalFields.push('totalBudgeted');
  else totalFields.push(
    'incomeAvailable', 'lastMonthOverspent', 'forNextMonth', 'totalBudgeted',
    'toBudget', 'fromLastMonth',
  );
  for (const field of totalFields) _requireInteger(raw, field, month, field);

  if (!Array.isArray(raw.categoryGroups) || raw.categoryGroups.length === 0) {
    throw new BudgetSnapshotError('categoryGroups must be a non-empty array', month, 'categoryGroups');
  }
  const groupIds = new Set();
  const categoryIds = new Set();
  for (const group of raw.categoryGroups) {
    _requireObject(group, month, 'category group is not an object');
    const id = _requireText(group, 'id', month, 'categoryGroups.id');
    _requireText(group, 'name', month, `categoryGroups.${id}.name`);
    if (groupIds.has(id)) throw new BudgetSnapshotError('duplicate category group id', month, id);
    groupIds.add(id);
    _requireBoolean(group, 'is_income', month, `${id}.is_income`);
    _requireBoolean(group, 'hidden', month, `${id}.hidden`);
    if (!Array.isArray(group.categories)) {
      throw new BudgetSnapshotError('category group categories must be an array', month, id);
    }

    if (group.is_income && mode === 'envelope') {
      _requireInteger(group, 'received', month, `${id}.received`);
    } else {
      _requireInteger(group, 'budgeted', month, `${id}.budgeted`);
      if (group.is_income) _requireInteger(group, 'received', month, `${id}.received`);
      else _requireInteger(group, 'spent', month, `${id}.spent`);
      _requireInteger(group, 'balance', month, `${id}.balance`);
    }
    for (const category of group.categories) {
      _validateCategory(category, group, mode, month, categoryIds);
    }
  }
  return true;
}

function _categoryState({ capacity, balance, spent, allocated, carriedIn, toBudget }) {
  if (toBudget < 0) return 'overallocated';
  if (balance < 0) return 'overspent';
  if (capacity === 0 && spent === 0) return 'empty';
  if (carriedIn > 0 && spent > allocated) return 'drawdown';
  if (capacity > 0 || spent > 0) return 'funded';
  return 'empty';
}

/**
 * O mês como o Actual o devolveria se ninguém tivesse orçado nele: cada
 * categoria de despesa perde o orçado e o saldo desconta o mesmo valor, e o
 * `toBudget` recebe de volta o que estava alocado.
 *
 * Serve à fronteira do Envelope. A abertura zera o mês de corte gravando nele
 * um orçado igual ao gasto de cada categoria — contabilidade de abertura, não
 * decisão de orçamento. Lido cru, esse mês pareceria financiado e 100% dentro
 * do orçado; lido assim, fica igual aos outros meses anteriores ao Envelope.
 * @param {any} raw
 */
function _withoutEnvelopeAllocations(raw) {
  let allocated = 0;
  const categoryGroups = raw.categoryGroups.map(group => {
    if (group.is_income) return group;
    let groupAllocated = 0;
    const categories = group.categories.map(category => {
      groupAllocated += category.budgeted;
      return { ...category, budgeted: 0, balance: category.balance - category.budgeted };
    });
    allocated += groupAllocated;
    return { ...group, categories, budgeted: 0, balance: group.balance - groupAllocated };
  });
  return {
    ...raw,
    categoryGroups,
    totalBudgeted: 0,
    totalBalance: raw.totalBalance - allocated,
    toBudget: raw.toBudget + allocated,
  };
}

/**
 * Normalize the SDK's getBudgetMonth response. IDs come directly from the
 * category/group model embedded in that response.
 *
 * Em Envelope, mês anterior a `envelopeStart` é lido sem alocação
 * ({@link _withoutEnvelopeAllocations}).
 *
 * @param {any} raw
 * @param {BudgetMode} mode
 * @param {{month?: string, envelopeStart?: string}} [options]
 */
function normalizeBudgetMonth(raw, mode, { month, envelopeStart = _envelopeStartMonth() } = {}) {
  validateActualBudgetMonth(raw, month, mode);
  const beforeEnvelopeStart = mode === 'envelope' && Boolean(envelopeStart) && raw.month < envelopeStart;
  if (beforeEnvelopeStart) raw = _withoutEnvelopeAllocations(raw);
  const groups = raw.categoryGroups;
  const normalizedGroups = [];
  let allocatedTotal = 0;
  const toBudget = mode === 'envelope' ? raw.toBudget : 0;

  for (const group of groups) {
    const categories = [];
    let groupSpent = 0;
    for (const cat of (group.categories || [])) {
      const isIncome = group.is_income;
      const rawActivity = isIncome ? cat.received : cat.spent;
      const netActivity = isIncome ? rawActivity : -rawActivity;
      const spent = isIncome ? 0 : Math.max(0, netActivity);
      const received = isIncome ? rawActivity : Math.max(0, rawActivity);
      const allocated = mode === 'envelope' && isIncome ? null : cat.budgeted;
      const balance = isIncome && mode === 'envelope' ? null : (cat.balance ?? null);
      const carriedIn = mode === 'envelope' && !isIncome
        ? balance - allocated + netActivity
        : null;
      const capacity = mode === 'envelope' && !isIncome
        ? carriedIn + allocated
        : null;
      const carryover = mode === 'envelope' && !isIncome
        ? cat.carryover
        : mode === 'tracking' ? Boolean(cat.carryover) : false;
      const category = {
        id: cat.id,
        name: cat.name,
        hidden: Boolean(cat.hidden),
        allocated,
        netActivity,
        spent,
        received,
        balance,
        targetHeadroom: mode === 'tracking' ? balance : null,
        carriedIn,
        capacity,
        carryover,
        overspentAmount: mode === 'envelope' && balance != null ? Math.max(0, -balance) : 0,
        state: mode === 'envelope'
          ? _categoryState({ capacity, balance, spent, allocated, carriedIn, toBudget })
          : null,
      };
      categories.push(category);
      if (!isIncome) {
        groupSpent += spent;
        allocatedTotal += allocated;
      }
    }
    const isIncome = group.is_income;
    normalizedGroups.push({
      id: group.id,
      name: group.name,
      isIncome,
      hidden: Boolean(group.hidden),
      allocated: isIncome ? (mode === 'tracking' ? group.budgeted : null) : group.budgeted,
      spent: isIncome ? null : groupSpent,
      balance: isIncome && mode === 'envelope' ? null : (group.balance ?? null),
      categories,
    });
  }

  const totals = {
    receivedIncome: raw.totalIncome,
    allocated: mode === 'envelope' ? allocatedTotal : raw.totalBudgeted,
    spent: Math.max(0, -raw.totalSpent),
    balance: raw.totalBalance,
    toBudget: mode === 'envelope' ? raw.toBudget : null,
    fromLastMonth: mode === 'envelope' ? raw.fromLastMonth : null,
    lastMonthOverspent: mode === 'envelope' ? raw.lastMonthOverspent : null,
    heldForNextMonth: mode === 'envelope' ? raw.forNextMonth : null,
  };

  const frozenGroups = normalizedGroups.map(group => Object.freeze({
    ...group,
    categories: Object.freeze(group.categories.map(category => Object.freeze(category))),
  }));
  return Object.freeze({
    mode,
    month: raw.month,
    source: 'actual-api',
    available: true,
    unavailableReason: null,
    ...(beforeEnvelopeStart ? { beforeEnvelopeStart: true } : {}),
    totals: Object.freeze(totals),
    groups: Object.freeze(frozenGroups),
  });
}

function unavailableBudgetMonth(month, mode, reason) {
  return Object.freeze({
    mode,
    month,
    source: 'actual-api',
    available: false,
    unavailableReason: reason,
    totals: null,
    groups: Object.freeze([]),
  });
}

async function _loadAttempt(months, mode, apiRef) {
  const availableMonths = await apiRef.getBudgetMonths();
  if (!Array.isArray(availableMonths)) throw new BudgetSnapshotError('SDK getBudgetMonths() did not return an array');
  const existing = new Set(availableMonths.map(String));
  const rawByMonth = new Map();
  const snapshots = new Map();
  const missingMonths = [];
  for (const month of months) {
    if (!existing.has(month)) {
      missingMonths.push(month);
      continue;
    }
    let raw;
    try {
      suppressConsole(getVerbose());
      raw = await apiRef.getBudgetMonth(month);
    } catch {
      snapshots.set(month, unavailableBudgetMonth(month, mode, 'snapshot_api_error'));
      continue;
    } finally { restoreConsole(); }
    try {
      snapshots.set(month, normalizeBudgetMonth(raw, mode, { month }));
      rawByMonth.set(month, raw);
    } catch (error) {
      if (!(error instanceof BudgetSnapshotError)) throw error;
      observability.recordBudgetFailure(error.field || error.reason, { mode });
      log(`  ⚠️ snapshot de orçamento inválido: mês ${month}, campo ${error.field || 'desconhecido'}`);
      snapshots.set(month, unavailableBudgetMonth(month, mode, 'snapshot_invalid'));
    }
  }
  return { rawByMonth, snapshots, missingMonths };
}

/**
 * Load one immutable-by-convention context for a request/tick. A mode change
 * observed during the load causes one complete retry; a second change fails
 * instead of mixing Tracking and Envelope cells.
 *
 * @param {string[]} months
 * @param {{api?: any, readMode?: () => BudgetMode}} [options]
 */
async function loadBudgetContext(months, { api: apiOption, readMode = readBudgetMode } = {}) {
  const requested = [...new Set((months || []).map(String))];
  const apiRef = apiOption || await loadActualAPI();
  const startedAt = Date.now();
  let mode = readMode();
  const modeNotice = observability.noteBudgetMode(mode);
  if (modeNotice.shouldLog) {
    log(`  🔄 modo de orçamento alterado: ${modeNotice.previous} -> ${mode}`);
  }
  let attempt;
  for (let retry = 0; retry < 2; retry++) {
    const startedAttempt = Date.now();
    try {
      attempt = await _loadAttempt(requested, mode, apiRef);
    } catch (error) {
      observability.recordBudgetFailure(error?.name || 'snapshot_load_error', {
        mode, durationMs: Date.now() - startedAttempt,
      });
      throw error;
    }
    const afterMode = readMode();
    if (afterMode === mode) {
      observability.recordBudgetLoad({
        mode,
        durationMs: Date.now() - startedAt,
        available: requested.length === 0
          || (attempt.missingMonths.length === 0
            && [...attempt.snapshots.values()].every(snapshot => snapshot.available)),
        missingMonths: attempt.missingMonths.length,
        error: attempt.missingMonths.length > 0
          ? 'snapshot_missing'
          : [...attempt.snapshots.values()].find(snapshot => !snapshot.available)?.unavailableReason || null,
      });
      const context = {
        mode,
        source: 'actual-api',
        requestedMonths: requested,
        snapshots: attempt.snapshots,
        budgetByMonth: attempt.snapshots,
        rawByMonth: attempt.rawByMonth,
        missingMonths: attempt.missingMonths,
        loadedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
      };
      if (context.durationMs > 250) log(`  ⏱️ snapshot de orçamento carregado em ${context.durationMs} ms`);
      return Object.freeze(context);
    }
    const retryNotice = observability.noteBudgetMode(afterMode);
    if (retryNotice.shouldLog) {
      log(`  🔄 modo de orçamento alterado: ${retryNotice.previous} -> ${afterMode}`);
    }
    mode = afterMode;
  }
  throw new BudgetModeChangedDuringLoadError();
}

module.exports = {
  BUDGET_TABLES,
  buildIncomeExpectation,
  UnsupportedBudgetModeError,
  BudgetSnapshotError,
  BudgetModeChangedDuringLoadError,
  readBudgetMode,
  budgetTableForMode,
  isLegacyTrackingDatabase,
  readRawAllocations,
  readLatestBudgetMonth,
  readAllocationStats,
  validateActualBudgetMonth,
  normalizeBudgetMonth,
  unavailableBudgetMonth,
  loadBudgetContext,
};
