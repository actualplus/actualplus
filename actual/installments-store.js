'use strict';
// @ts-check

// Espelha `bills-store.js`: validação estrutural completa na leitura E na
// escrita. Guarda, por conta Actual e id de transação da Pluggy, o que o
// `raw_synced_data` perde ou congela no parcelamento (ver
// `installmentDetailsOf`, pluggy/payload.js). Leitura falha = cache vazio: as
// parcelas voltam ao payload importado, nunca somem.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'installments.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'invalid']);
const FAILURE_STATES = new Set(['unavailable', 'invalid']);
const DETAIL_KEYS = ['purchaseDate', 'billId', 'billForecastDate'];

/** @returns {InstallmentDetailsDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, accounts: {} }; }

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

/** @param {unknown} value */
function isTimestamp(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value));
}

/** @param {unknown} value @param {RegExp} shape */
function isNullableText(value, shape) {
  return value === null || (typeof value === 'string' && shape.test(value));
}

/** @param {unknown} value @returns {value is InstallmentDetails} */
function isDetails(value) {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length === DETAIL_KEYS.length && keys.every(key => DETAIL_KEYS.includes(key))
    && isNullableText(value.purchaseDate, /^\d{4}-\d{2}-\d{2}$/)
    && isNullableText(value.billId, /./)
    && isNullableText(value.billForecastDate, /^\d{4}-(0[1-9]|1[0-2])$/);
}

/** @param {unknown} value */
function isTransactions(value) {
  return isRecord(value) && Object.entries(value).every(([id, details]) => id !== '' && isDetails(details));
}

/** @param {unknown} value @returns {value is InstallmentDetailsEntry} */
function isEntry(value) {
  return isRecord(value)
    && Object.keys(value).length === 3
    && isTransactions(value.transactions)
    && (value.lastAttemptAt === null || isTimestamp(value.lastAttemptAt))
    && typeof value.lastAttemptState === 'string' && ATTEMPT_STATES.has(value.lastAttemptState);
}

/** @param {unknown} value @returns {value is InstallmentDetailsDocument} */
function isDocument(value) {
  return isRecord(value) && Object.keys(value).length === 2
    && value.schemaVersion === SCHEMA_VERSION && isRecord(value.accounts)
    && Object.entries(value.accounts).every(([accountId, entry]) => accountId !== '' && isEntry(entry));
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createInstallmentsStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'installments', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** Marca barata do documento (sem ler nem validar): muda a cada escrita.
   * @returns {string} */
  function stamp() { return documents.marca(); }

  /** @returns {InstallmentDetailsDocument} */
  function read() { return documents.ler(); }

  /** Sucesso substitui a conta inteira: id que a Pluggy não devolve mais sai.
   * @param {{attemptedAt: string, successes: Map<string, Record<string, InstallmentDetails>>, failures: Map<string, string>}} batch */
  function recordBatch({ attemptedAt, successes, failures }) {
    if (!isTimestamp(attemptedAt)) throw new TypeError('attemptedAt must be a timestamp');
    documents.atualizar(/** @param {InstallmentDetailsDocument} document */ document => {
      /** @type {InstallmentDetailsDocument} */
      const merged = { schemaVersion: SCHEMA_VERSION, accounts: { ...document.accounts } };
      for (const [accountId, transactions] of successes) {
        if (!isTransactions(transactions)) throw new TypeError('installment details are invalid');
        merged.accounts[accountId] = { transactions, lastAttemptAt: attemptedAt, lastAttemptState: 'success' };
      }
      for (const [accountId, state] of failures) {
        if (typeof state !== 'string' || !FAILURE_STATES.has(state)) throw new TypeError('failure state is invalid');
        merged.accounts[accountId] = {
          transactions: document.accounts[accountId]?.transactions || {},
          lastAttemptAt: attemptedAt, lastAttemptState: /** @type {'unavailable'|'invalid'} */ (state),
        };
      }
      return merged;
    });
  }

  return { filePath, read, stamp, recordBatch, importarLegado: documents.importarLegado };
}

const installmentsStore = createInstallmentsStore();

module.exports = { createInstallmentsStore, installmentsStore, emptyDocument };
