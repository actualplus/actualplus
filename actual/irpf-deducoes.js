'use strict';
// @ts-check
//
// Leitura do razão para as candidatas à dedução do IRPF: resolve as três listas de categorias
// contra o orçamento vivo e devolve só os lançamentos delas. Notas e descrições são lidas aqui
// apenas para reconhecer pagamento de fatura sem vínculo e não saem do módulo.

const dates = require('../lib/dates.js');
const { accountCurrency } = require('../lib/format-shared.js');
const { isCardPaymentNotes, _dateStrToInt } = require('./db.js');
const { foldKeepSpaces } = require('../lib/text.js');
const { accountType } = require('./account-type.js');

/** @typedef {import('./categories.js').CategoryRef} CategoryRef */
/** @typedef {'medical'|'education'|'eligible_pension'} MappedType */
/** @typedef {{configured: boolean, categoryIds: string[], missing: string[]}} Mapping */
/** @typedef {{id: string, date: string, amount: number, categoryId: string, payeeId: string|null,
 *   parentId: string|null, transfer: boolean, cardPayment: boolean, currency: string}} LedgerRow */

/** Categorias e grupos vivos do orçamento. @param {import('better-sqlite3').Database} db */
function catalog(db) {
  const categories = /** @type {{id: string, name: string, cat_group: string}[]} */ (
    db.prepare('SELECT id, name, cat_group FROM categories WHERE tombstone = 0').all());
  const groups = /** @type {{id: string, name: string}[]} */ (
    db.prepare('SELECT id, name FROM category_groups WHERE tombstone = 0').all());
  return { categories, groups };
}

/** IDs de categoria de uma referência; `null` quando o alvo não existe mais.
 * @param {CategoryRef} ref @param {ReturnType<typeof catalog>} live @returns {string[]|null} */
function idsOf(ref, { categories, groups }) {
  const id = typeof ref === 'string' ? '' : ref.id?.trim() ?? '';
  const name = typeof ref === 'string' ? ref.trim() : ref.rotulo?.trim() ?? '';
  const type = typeof ref === 'string' ? undefined : ref.tipo;
  const matches = (/** @type {{id: string, name: string}} */ item) =>
    (id ? item.id === id : item.name === name);
  const category = type === 'grupo' ? undefined : categories.filter(matches);
  if (category?.length) return category.map(item => item.id);
  const group = type === 'categoria' ? [] : groups.filter(matches);
  if (!group.length) return null;
  const groupIds = new Set(group.map(item => item.id));
  return categories.filter(item => groupIds.has(item.cat_group)).map(item => item.id);
}

/** @param {CategoryRef[]} refs @param {ReturnType<typeof catalog>} live @returns {Mapping} */
function resolveList(refs, live) {
  const ids = new Set();
  /** @type {string[]} */
  const missing = [];
  for (const ref of refs) {
    const found = idsOf(ref, live);
    if (found) for (const id of found) ids.add(id);
    else missing.push(typeof ref === 'string' ? '' : ref.id ?? '');
  }
  return { configured: refs.length > 0, categoryIds: [...ids], missing };
}

/** Pagamento de fatura sem vínculo: crédito no cartão ou débito fora dele que cita a fatura.
 * @param {{amount: number, accountId: string, accountName: string, notes: string|null,
 *   imported_payee: string|null}} row */
function isUnlinkedCardPayment(row) {
  const texts = [row.notes, row.imported_payee].filter(Boolean);
  return accountType(row.accountName, row.accountId) === 'creditCard'
    ? row.amount > 0 && texts.some(text => isCardPaymentNotes(text))
    : row.amount < 0 && texts.some(text => foldKeepSpaces(text).includes('fatura'));
}

/** @param {import('better-sqlite3').Database} db @param {string[]} ids
 * @param {{from: string, to: string}} window @returns {LedgerRow[]} */
function readRows(db, ids, { from, to }) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(', ');
  const rows = /** @type {any[]} */ (db.prepare(`
    SELECT t.id, t.date, t.amount, t.payee, t.parent_id, t.transfer_id, t.notes, t.imported_payee,
           COALESCE(cm.transferId, t.category) AS categoryId,
           a.id AS accountId, a.name AS accountName
    FROM v_transactions t
    JOIN accounts a ON a.id = t.account
    LEFT JOIN category_mapping cm ON cm.id = t.category
    WHERE t.tombstone = 0 AND t.is_parent = 0 AND a.tombstone = 0 AND a.offbudget = 0
      AND COALESCE(t.starting_balance_flag, 0) = 0 AND t.date BETWEEN ? AND ?
      AND COALESCE(cm.transferId, t.category) IN (${marks})
    ORDER BY t.date, t.id`).all(_dateStrToInt(from), _dateStrToInt(to), ...ids));
  return rows.map(row => ({
    id: row.id, date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount,
    categoryId: row.categoryId, payeeId: row.payee || null, parentId: row.parent_id || null,
    transfer: Boolean(row.transfer_id), cardPayment: isUnlinkedCardPayment(row),
    currency: accountCurrency(row.accountName),
  }));
}

/**
 * Mapeamento resolvido e lançamentos das categorias mapeadas na janela.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: string, to: string, refs: Record<MappedType, CategoryRef[]>}} query
 * @returns {{mapping: Record<MappedType, Mapping>, rows: LedgerRow[]}}
 */
function readDeductionLedger(db, { from, to, refs }) {
  const live = catalog(db);
  const mapping = {
    medical: resolveList(refs.medical, live),
    education: resolveList(refs.education, live),
    eligible_pension: resolveList(refs.eligible_pension, live),
  };
  const ids = [...new Set(Object.values(mapping).flatMap(item => item.categoryIds))];
  return { mapping, rows: readRows(db, ids, { from, to }) };
}

module.exports = { readDeductionLedger };
