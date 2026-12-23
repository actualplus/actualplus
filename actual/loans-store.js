'use strict';
// @ts-check

// Espelha `bills-store.js`/`consent-health-store.js`: validação estrutural
// completa na leitura E na escrita. Chave é o ITEM Pluggy (Loans é por item,
// não por conta configurada — mesmo raciocínio do consent-health-store).

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'loans.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'not-found', 'invalid']);
const FAILURE_STATES = new Set(['unavailable', 'not-found', 'invalid']);

/** @returns {LoansDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, items: {} }; }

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

/** @param {unknown} value @returns {value is Loan} */
function isLoan(value) {
  return isRecord(value)
    && hasOnlyKeys(value, [
      'id', 'itemId', 'institutionName', 'type', 'originalAmount', 'outstandingBalance',
      'cet', 'interestRate', 'termMonths', 'installmentsPaid', 'installmentsRemaining',
      'installmentsOverdue', 'contractDate', 'dueDate',
    ])
    && typeof value.id === 'string' && !!value.id
    && typeof value.itemId === 'string' && !!value.itemId
    && typeof value.institutionName === 'string'
    && typeof value.type === 'string'
    && isCents(value.originalAmount)
    && isCents(value.outstandingBalance)
    && (value.cet === null || typeof value.cet === 'number')
    && (value.interestRate === null || typeof value.interestRate === 'number')
    && (value.termMonths === null || (typeof value.termMonths === 'number' && Number.isInteger(value.termMonths)))
    && (value.installmentsPaid === null || (typeof value.installmentsPaid === 'number' && Number.isInteger(value.installmentsPaid)))
    && (value.installmentsRemaining === null || (typeof value.installmentsRemaining === 'number' && Number.isInteger(value.installmentsRemaining)))
    && (value.installmentsOverdue === null || (typeof value.installmentsOverdue === 'number' && Number.isInteger(value.installmentsOverdue)))
    && (value.contractDate === null || typeof value.contractDate === 'string')
    && (value.dueDate === null || typeof value.dueDate === 'string');
}

/** @param {unknown} value @returns {value is LoansEntry} */
function isEntry(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['loans', 'lastAttemptAt', 'lastAttemptState'])
    && Array.isArray(value.loans) && value.loans.every(isLoan)
    && (value.lastAttemptAt === null || isTimestamp(value.lastAttemptAt))
    && typeof value.lastAttemptState === 'string' && ATTEMPT_STATES.has(value.lastAttemptState);
}

/** @param {unknown} value @returns {value is LoansDocument} */
function isDocument(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'items'])
    || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.items)) return false;
  return Object.entries(value.items).every(([itemId, entry]) => itemId !== '' && isEntry(entry));
}

/** @param {Loan[]} loans @returns {Loan[]} */
function storedLoans(loans) {
  if (!Array.isArray(loans) || !loans.every(isLoan)) throw new TypeError('loans are invalid');
  return loans;
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createLoansStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'loans', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath, db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {LoansDocument} */
  function read() { return documents.ler(); }

  /** @param {{attemptedAt: string, successes: Map<string, Loan[]>, failures: Map<string, string>}} batch */
  function recordBatch({ attemptedAt, successes, failures }) {
    if (!isTimestamp(attemptedAt)) throw new TypeError('attemptedAt must be a timestamp');
    documents.atualizar(/** @param {LoansDocument} document */ document => {
      /** @type {LoansDocument} */
      const merged = { schemaVersion: SCHEMA_VERSION, items: { ...document.items } };
      for (const [itemId, loans] of successes) {
        merged.items[itemId] = {
          loans: storedLoans(loans), lastAttemptAt: attemptedAt, lastAttemptState: 'success',
        };
      }
      for (const [itemId, state] of failures) {
        if (typeof state !== 'string' || !FAILURE_STATES.has(state)) throw new TypeError('failure state is invalid');
        merged.items[itemId] = {
          loans: document.items[itemId]?.loans || [],
          lastAttemptAt: attemptedAt, lastAttemptState: /** @type {'unavailable'|'not-found'|'invalid'} */ (state),
        };
      }
      return merged;
    });
  }

  return { filePath, read, recordBatch };
}

const loansStore = createLoansStore();

module.exports = { createLoansStore, loansStore, emptyDocument };
