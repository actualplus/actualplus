'use strict';
// @ts-check

const { withDb } = require('./db.js');
const { accountCurrency } = require('../lib/format-shared.js');
const { dateIntToIso } = require('./schedule-occurrences.js');

/**
 * Leitura compartilhada com o caixa, que resolve transferências por favorecidos ativos.
 * @param {string} [extraColumns] colunas a mais, já com a vírgula inicial
 * @param {{includeDeletedPayees?: boolean}} [options]
 */
const scheduleRowsSql = (extraColumns = '', { includeDeletedPayees = false } = {}) => `
    SELECT s.id, s.name, s.next_date, s._amount, s._date, s._actions${extraColumns},
           s.posts_transaction, s._conditions, s._payee AS payeeId,
           a.id AS sourceAccount, a.name AS sourceName,
           a.offbudget AS sourceOffbudget, a.closed AS sourceClosed,
           p.transfer_acct AS transferAccount,
           da.id AS destinationAccount, da.name AS destinationName,
           da.offbudget AS destinationOffbudget, da.closed AS destinationClosed
    FROM v_schedules s
    LEFT JOIN accounts a ON a.id = s._account AND a.tombstone = 0
    LEFT JOIN payees p ON p.id = s._payee${includeDeletedPayees ? '' : ' AND p.tombstone = 0'}
    LEFT JOIN accounts da ON da.id = p.transfer_acct AND da.tombstone = 0
    WHERE s.tombstone = 0`;

/**
 * Regra de recorrência gravada no agendamento (JSON em `_date`); data única
 * (string) devolve `null`.
 * @param {unknown} raw @returns {Record<string, any>|null}
 */
function _scheduleRule(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try {
    const rule = JSON.parse(raw);
    return rule && typeof rule === 'object' ? rule : null;
  } catch { return null; }
}

/** @param {string|null} raw */
function _configuredActions(raw) {
  try {
    const actions = JSON.parse(raw);
    return Array.isArray(actions) ? actions : null;
  } catch { return null; }
}

/** @param {unknown} value @returns {number|null} */
function _cents(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

/** @param {number|string|null} raw */
function _range(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? { num1: _cents(value.num1), num2: _cents(value.num2) } : null;
  } catch { return null; }
}

/**
 * A view extrai valor e operador da condição de valor da regra do Actual.
 * `isapprox` guarda uma referência e `isbetween` guarda os limites originais.
 * @param {number|string|null} raw @param {string|null} operator
 */
function _configuredAmount(raw, operator) {
  if (raw == null && operator == null) return null;
  const kind = operator === 'is' ? 'fixed'
    : operator === 'isapprox' || operator === 'isbetween' ? 'variable' : 'unknown';
  return {
    kind, operator, cents: _cents(raw), range: operator === 'isbetween' ? _range(raw) : null,
    source: /** @type {const} */ ('schedule-rule-condition'),
  };
}

/** @param {unknown} value @returns {string|null} */
function _isoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** @param {string|null} raw @param {number|string|null} nextDate */
function _configuredCalendar(raw, nextDate) {
  const rule = _scheduleRule(raw);
  const once = _isoDate(raw);
  const weekendAdjustment = rule
    && (typeof rule.skipWeekend === 'boolean' || typeof rule.weekendSolveMode === 'string')
    ? { enabled: rule.skipWeekend ?? null, direction: rule.weekendSolveMode ?? null } : null;
  return {
    rule,
    startDate: once ?? _isoDate(rule?.start),
    endDate: once ?? (rule?.endMode === 'on_date' ? _isoDate(rule.endDate) : null),
    nextDate: /^\d{8}$/.test(String(nextDate)) ? dateIntToIso(nextDate) : null,
    weekendAdjustment,
  };
}

/**
 * O ID configurado sobrevive à ausência de metadados da conta. A moeda vem
 * da convenção de nomes do app, pois o Actual não tem campo de moeda.
 * @param {string|null} id @param {string|null} name
 * @param {0|1|null} closed @param {0|1|null} offBudget
 */
function _configuredAccount(id, name, closed, offBudget) {
  if (id == null) return null;
  const currency = name ? accountCurrency(name) : null;
  return {
    id, name, closed: closed == null ? null : Boolean(closed),
    offBudget: offBudget == null ? null : Boolean(offBudget),
    currency, currencySource: currency ? /** @type {const} */ ('account-name') : null,
  };
}

/**
 * `categoryId` segue categoria mesclada ou apagada com transferência, como no
 * caixa. `actions` é a configuração original: os IDs dela não são remapeados.
 * @param {object} row @param {Map<string, {catId: string, category: string}>} categoryMap
 */
function _definition(row, categoryMap) {
  const actions = _configuredActions(row._actions);
  // Fórmulas também configuram split, embora a projeção local não as avalie.
  const split = actions?.some(action => Number(action?.options?.splitIndex) > 0) ?? null;
  const configured = split === false
    ? actions.slice().reverse().find(action => action?.op === 'set' && action.field === 'category')?.value ?? null
    : null;
  const categoryId = categoryMap.get(configured)?.catId ?? configured;
  return {
    id: row.id,
    name: row.name,
    status: row.completed == null ? null : row.completed ? 'completed' : 'active',
    calendar: _configuredCalendar(row._date, row.next_date),
    payeeId: row.payeeId ?? null,
    account: _configuredAccount(row.accountId, row.sourceName, row.sourceClosed, row.sourceOffbudget),
    transferAccount: _configuredAccount(row.transferAccount, row.destinationName,
      row.destinationClosed, row.destinationOffbudget),
    categoryId,
    categoryName: categoryMap.get(categoryId)?.category ?? null,
    split,
    actions,
    amount: _configuredAmount(row._amount, row._amountOp),
  };
}

/**
 * Inventário das definições atuais, inclusive concluídas. Preserva o término
 * por contagem na regra e a próxima data gravada, sem expandir o calendário.
 * @param {import('better-sqlite3').Database} [db]
 */
function fetchScheduleDefinitions(db) {
  // cash-events.js importa este módulo: o require no topo fecharia um ciclo.
  const { _fetchCategoryMap } = require('./cash-events.js');
  const read = handle => {
    const categoryMap = _fetchCategoryMap(handle);
    return handle.prepare(
      `${scheduleRowsSql(', s.completed, s._account AS accountId, s._amountOp', {
        includeDeletedPayees: true,
      })} ORDER BY s.id COLLATE BINARY`,
    ).all().map(row => _definition(row, categoryMap));
  };
  return db ? read(db) : withDb(read);
}

module.exports = { fetchScheduleDefinitions, scheduleRowsSql, _scheduleRule };
