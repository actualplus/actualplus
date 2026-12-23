'use strict';
// @ts-check

// Espelha `financial-profile-store.js`/`consent-health-store.js`: validação
// estrutural completa na leitura E na escrita (`storedBills` lança em vez de
// gravar um documento que a leitura seguinte rejeitaria em silêncio).

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'bills.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'not-found', 'invalid']);
const FAILURE_STATES = new Set(['unavailable', 'not-found', 'invalid']);

/** @returns {BillsDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, accounts: {} }; }

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

/** @param {unknown} value */
function isTimestamp(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value));
}

/** @param {unknown} value */
function isCents(value) {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

/** @param {object} value @param {string[]} keys */
function hasOnlyKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every(key => keys.includes(key));
}

/** @param {unknown} value */
function isPayment(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['amount', 'date'])
    && typeof value.amount === 'number' && Number.isSafeInteger(value.amount)
    && (value.date === null || typeof value.date === 'string');
}

/** @param {unknown} value @returns {value is Bill} */
function isBill(value) {
  return isRecord(value)
    && hasOnlyKeys(value, [
      'id', 'dueDate', 'closingDate', 'totalAmount', 'minimumPaymentAmount',
      'totalInstallments', 'payments', 'paidAmount', 'remainingAmount',
    ])
    && typeof value.id === 'string' && !!value.id
    && (value.dueDate === null || typeof value.dueDate === 'string')
    && (value.closingDate === null || typeof value.closingDate === 'string')
    && isCents(value.totalAmount)
    && isCents(value.minimumPaymentAmount)
    && (value.totalInstallments === null
      || (typeof value.totalInstallments === 'number' && Number.isInteger(value.totalInstallments)))
    && Array.isArray(value.payments) && value.payments.every(isPayment)
    && isCents(value.paidAmount)
    && isCents(value.remainingAmount);
}

/** @param {unknown} value @returns {value is BillsEntry} */
function isEntry(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['bills', 'lastAttemptAt', 'lastAttemptState'])
    && Array.isArray(value.bills) && value.bills.every(isBill)
    && (value.lastAttemptAt === null || isTimestamp(value.lastAttemptAt))
    && typeof value.lastAttemptState === 'string' && ATTEMPT_STATES.has(value.lastAttemptState);
}

/** @param {unknown} value @returns {value is BillsDocument} */
function isDocument(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'accounts'])
    || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.accounts)) return false;
  return Object.entries(value.accounts).every(([actualAccountId, entry]) =>
    actualAccountId !== '' && isEntry(entry));
}

/** @param {Bill[]} bills @returns {Bill[]} */
function storedBills(bills) {
  if (!Array.isArray(bills) || !bills.every(isBill)) throw new TypeError('bills are invalid');
  return bills;
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createBillsStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'bills', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath, db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** Marca barata do documento (sem ler nem validar): muda a cada escrita.
   * @returns {string} */
  function stamp() { return documents.marca(); }

  /** @returns {BillsDocument} */
  function read() { return documents.ler(); }

  /** @param {{attemptedAt: string, successes: Map<string, Bill[]>, failures: Map<string, string>}} batch */
  function recordBatch({ attemptedAt, successes, failures }) {
    if (!isTimestamp(attemptedAt)) throw new TypeError('attemptedAt must be a timestamp');
    documents.atualizar(/** @param {BillsDocument} document */ document => {
      /** @type {BillsDocument} */
      const merged = { schemaVersion: SCHEMA_VERSION, accounts: { ...document.accounts } };
      for (const [actualAccountId, bills] of successes) {
        merged.accounts[actualAccountId] = {
          bills: storedBills(bills), lastAttemptAt: attemptedAt, lastAttemptState: 'success',
        };
      }
      for (const [actualAccountId, state] of failures) {
        if (typeof state !== 'string' || !FAILURE_STATES.has(state)) throw new TypeError('failure state is invalid');
        merged.accounts[actualAccountId] = {
          bills: document.accounts[actualAccountId]?.bills || [],
          lastAttemptAt: attemptedAt, lastAttemptState: /** @type {'unavailable'|'not-found'|'invalid'} */ (state),
        };
      }
      return merged;
    });
  }

  return { filePath, read, stamp, recordBatch };
}

const billsStore = createBillsStore();

module.exports = { createBillsStore, billsStore, emptyDocument };
