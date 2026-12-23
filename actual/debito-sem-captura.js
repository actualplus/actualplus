'use strict';
// @ts-check

const dates = require('../lib/dates.js');
const { isCardDebitPayload } = require('../pluggy/payload.js');
const { withDb } = require('./db.js');
const { capturaStore } = require('./captura-store.js');
const { actualBudget } = require('../config/config.js');

const WINDOW_DAYS = 30;

/** @typedef {{id: string, accountId: string, accountName: string|null, date: string, amount: number}} Debit */
/** @typedef {Debit & {semFavorecido: boolean}} DebitRow */
/** @typedef {{gravadas: Array<{txId: string, contaId: string, dia: string, valor: number}>,
 *   vinculadas: Array<{txId: string}>}} CaptureHistory */

/** @param {string} accountId @param {string} date @param {number} amount */
function matchKey(accountId, date, amount) {
  return JSON.stringify([accountId, date, amount]);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {DebitRow[]} debits
 * @param {CaptureHistory} history
 */
function matchedDebitIds(db, debits, { gravadas, vinculadas }) {
  const capturedIds = new Set([...vinculadas, ...gravadas].map(row => row.txId));
  /** @type {Map<string, string|null>} */
  const uniqueDebits = new Map();
  for (const row of debits) {
    if (capturedIds.has(row.id)) continue;
    const key = matchKey(row.accountId, row.date, row.amount);
    uniqueDebits.set(key, uniqueDebits.has(key) ? null : row.id);
  }

  // O ID pode estar no razão mesmo fora do recorte das compras importadas.
  const exists = db.prepare('SELECT 1 FROM transactions WHERE id = ? AND tombstone = 0');
  const captureCounts = new Map();
  for (const row of gravadas) {
    const key = matchKey(row.contaId, row.dia, row.valor);
    const debitId = uniqueDebits.get(key);
    if (debitId != null && !exists.get(row.txId)) {
      captureCounts.set(debitId, (captureCounts.get(debitId) ?? 0) + 1);
    }
  }
  for (const [debitId, count] of captureCounts) {
    if (count === 1) capturedIds.add(debitId);
  }
  return capturedIds;
}

/**
 * Leitura local, do débito mais recente ao mais antigo. Valores em centavos.
 * @param {import('better-sqlite3').Database} db
 * @param {string[]} accountIds IDs de contas correntes
 * @param {string} today
 * @param {() => CaptureHistory} readCaptures
 * @returns {Debit[]}
 */
function readUncapturedDebits(db, accountIds, today, readCaptures) {
  if (!accountIds.length) return [];
  const { startInt, endInt } = dates.rollingWindow(dates.parseIso(today), WINDOW_DAYS);
  const placeholders = accountIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT t.id, t.acct AS accountId, a.name AS accountName, t.date, t.amount, t.raw_synced_data AS raw,
      (t.description IS NULL OR t.description = '') AS semFavorecido
    FROM transactions t LEFT JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND COALESCE(t.isChild, 0) = 0
      AND (t.transferred_id IS NULL OR t.transferred_id = '')
      AND t.acct IN (${placeholders}) AND t.date BETWEEN ? AND ? AND t.amount < 0
      AND t.financial_id != '' AND t.raw_synced_data IS NOT NULL
    ORDER BY t.date DESC, t.id
  `).all(...accountIds, startInt, endInt);
  const debits = rows.filter(row => isCardDebitPayload(row.raw))
    .map(({ id, accountId, accountName, date, amount, semFavorecido }) => ({
      id, accountId, accountName, date: dates.isoDate(dates.parseAbDate(date)), amount,
      semFavorecido: Boolean(semFavorecido),
    }));
  if (!debits.some(row => row.semFavorecido)) return [];

  const capturedIds = matchedDebitIds(db, debits, readCaptures());
  return debits.filter(row => row.semFavorecido && !capturedIds.has(row.id))
    .map(({ id, accountId, accountName, date, amount }) => ({ id, accountId, accountName, date, amount }));
}

/** @param {string} [today] */
function listUncapturedDebits(today = dates.isoDate()) {
  const ids = (actualBudget.contas || []).filter(conta => conta.papel === 'corrente').map(conta => conta.id);
  if (!ids.length) return [];
  return withDb(db => readUncapturedDebits(db, ids, today, () => capturaStore().readStrict()));
}

module.exports = { listUncapturedDebits, readUncapturedDebits };
