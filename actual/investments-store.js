'use strict';
// @ts-check

// Espelha loans-store.js/bills-store.js: validação estrutural completa na
// leitura E na escrita. Chave é o ITEM Pluggy (mesma razão de loans-store —
// investimento é por item, não por conta configurada; a junção item→conta
// acontece em tempo de leitura em actual/investments.js, Task 4).
//
// Diferença deliberada em relação aos stores anteriores: cada entrada carrega
// `lastSuccessAt`, separado de `lastAttemptState`. Sem ele, um item que teve
// sucesso ontem e falhou hoje mostraria `lastAttemptState: 'unavailable'` hoje
// mesmo tendo `positions` válidas — e a reconciliação (Task 4) precisa saber
// "este item JÁ teve dado alguma vez" para não confundir "está desatualizado"
// com "nunca sincronizou".

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'investments.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'not-found', 'invalid']);
const FAILURE_STATES = new Set(['unavailable', 'not-found', 'invalid']);

/** @returns {InvestmentsDocument} */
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

/** @param {unknown} value @returns {value is InvestmentPosition} */
function isInvestmentPosition(value) {
  return isRecord(value)
    && hasOnlyKeys(value, [
      'id', 'itemId', 'type', 'subtype', 'netValue', 'amountWithdrawal',
      'dueDate', 'gracePeriodEnd', 'rate', 'quantity', 'updatedAt',
    ])
    && typeof value.id === 'string' && !!value.id
    && typeof value.itemId === 'string' && !!value.itemId
    && typeof value.type === 'string'
    && typeof value.subtype === 'string'
    && isCents(value.netValue)
    && isCents(value.amountWithdrawal)
    && (value.dueDate === null || typeof value.dueDate === 'string')
    && (value.gracePeriodEnd === null || typeof value.gracePeriodEnd === 'string')
    && (value.rate === null || typeof value.rate === 'number')
    && (value.quantity === null || typeof value.quantity === 'number')
    && (value.updatedAt === null || typeof value.updatedAt === 'string');
}

/** @param {unknown} value @returns {value is InvestmentsEntry} */
function isEntry(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['positions', 'lastAttemptAt', 'lastAttemptState', 'lastSuccessAt'])
    && Array.isArray(value.positions) && value.positions.every(isInvestmentPosition)
    && (value.lastAttemptAt === null || isTimestamp(value.lastAttemptAt))
    && typeof value.lastAttemptState === 'string' && ATTEMPT_STATES.has(value.lastAttemptState)
    && (value.lastSuccessAt === null || isTimestamp(value.lastSuccessAt));
}

/** @param {unknown} value @returns {value is InvestmentsDocument} */
function isDocument(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'items'])
    || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.items)) return false;
  return Object.entries(value.items).every(([itemId, entry]) => itemId !== '' && isEntry(entry));
}

/** @param {InvestmentPosition[]} positions @returns {InvestmentPosition[]} */
function storedPositions(positions) {
  if (!Array.isArray(positions) || !positions.every(isInvestmentPosition)) throw new TypeError('positions are invalid');
  return positions;
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createInvestmentsStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'investments', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {InvestmentsDocument} */
  function read() { return documents.ler(); }

  /** @param {{attemptedAt: string, successes: Map<string, InvestmentPosition[]>, failures: Map<string, string>}} batch */
  function recordBatch({ attemptedAt, successes, failures }) {
    if (!isTimestamp(attemptedAt)) throw new TypeError('attemptedAt must be a timestamp');
    documents.atualizar(/** @param {InvestmentsDocument} document */ document => {
      /** @type {InvestmentsDocument} */
      const merged = { schemaVersion: SCHEMA_VERSION, items: { ...document.items } };
      for (const [itemId, positions] of successes) {
        merged.items[itemId] = {
          positions: storedPositions(positions), lastAttemptAt: attemptedAt,
          lastAttemptState: 'success', lastSuccessAt: attemptedAt,
        };
      }
      for (const [itemId, state] of failures) {
        if (typeof state !== 'string' || !FAILURE_STATES.has(state)) throw new TypeError('failure state is invalid');
        const prev = document.items[itemId];
        merged.items[itemId] = {
          positions: prev?.positions || [],
          lastAttemptAt: attemptedAt,
          lastAttemptState: /** @type {'unavailable'|'not-found'|'invalid'} */ (state),
          lastSuccessAt: prev?.lastSuccessAt || null,
        };
      }
      return merged;
    });
  }

  return { filePath, read, recordBatch, importarLegado: documents.importarLegado };
}

const investmentsStore = createInvestmentsStore();

module.exports = { createInvestmentsStore, investmentsStore, emptyDocument };
