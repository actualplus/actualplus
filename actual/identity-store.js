'use strict';
// @ts-check

// Espelha loans-store.js/bills-store.js: validação estrutural completa na
// leitura E na escrita, write-once-por-sucesso. Diferença
// estrutural deliberada: candidates é achatado por DOCUMENTO, não por item —
// o mesmo CPF é esperado aparecer em vários itens (bancos diferentes do
// mesmo titular), e items[] só guarda proveniência de tentativa (sucesso/
// falha), não a lista em si.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');
const { candidateId } = require('./identity.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'identity-candidates.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'not-found', 'invalid']);
const FAILURE_STATES = new Set(['unavailable', 'not-found', 'invalid']);

/** @returns {IdentityDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, candidates: {}, items: {} }; }

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

/** @param {unknown} value */
function isTimestamp(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value));
}

/** @param {object} value @param {string[]} keys */
function hasOnlyKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every(key => keys.includes(key));
}

/** @param {unknown} value @returns {value is IdentityCandidate} */
function isCandidate(value) {
  return isRecord(value)
    && hasOnlyKeys(value, [
      'digits', 'documentType', 'institutionNames', 'itemIds',
      'firstSeenAt', 'lastSeenAt', 'dismissed', 'dismissedAt',
    ])
    && typeof value.digits === 'string' && !!value.digits
    && typeof value.documentType === 'string'
    && Array.isArray(value.institutionNames) && value.institutionNames.every(v => typeof v === 'string')
    && Array.isArray(value.itemIds) && value.itemIds.every(v => typeof v === 'string')
    && isTimestamp(value.firstSeenAt) && isTimestamp(value.lastSeenAt)
    && typeof value.dismissed === 'boolean'
    && (value.dismissedAt === null || isTimestamp(value.dismissedAt));
}

/** @param {unknown} value @returns {value is IdentityItemAttempt} */
function isItemAttempt(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['lastAttemptAt', 'lastAttemptState'])
    && (value.lastAttemptAt === null || isTimestamp(value.lastAttemptAt))
    && typeof value.lastAttemptState === 'string' && ATTEMPT_STATES.has(value.lastAttemptState);
}

/** @param {unknown} value @returns {value is IdentityDocument} */
function isDocument(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'candidates', 'items'])
    || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.candidates) || !isRecord(value.items)) return false;
  return Object.entries(value.candidates).every(([id, c]) => id !== '' && isCandidate(c))
    && Object.entries(value.items).every(([itemId, e]) => itemId !== '' && isItemAttempt(e));
}

/** @param {IdentityDocument} document @param {IdentityBatch} batch
 * @returns {IdentityDocument} */
function mergedDocument(document, { attemptedAt, foundByItem, failures, confirmedDocuments }) {
  /** @type {Record<string, IdentityCandidate>} */
  const candidates = { ...document.candidates };
  const confirmed = new Set(confirmedDocuments);

  for (const [itemId, { institutionName, candidates: found }] of foundByItem) {
    for (const { digits, documentType } of found) {
      if (confirmed.has(digits)) continue; // já confirmado — nunca vira candidato
      const id = candidateId(digits);
      const existing = candidates[id];
      candidates[id] = {
        digits, documentType,
        institutionNames: existing ? Array.from(new Set([...existing.institutionNames, institutionName])) : [institutionName],
        itemIds: existing ? Array.from(new Set([...existing.itemIds, itemId])) : [itemId],
        firstSeenAt: existing ? existing.firstSeenAt : attemptedAt,
        lastSeenAt: attemptedAt,
        dismissed: existing ? existing.dismissed : false,
        dismissedAt: existing ? existing.dismissedAt : null,
      };
    }
  }

  // Prune: qualquer candidato (novo ou pré-existente) cujo dígito já esteja
  // confirmado não pode permanecer — cobre confirmação feita por outro
  // caminho entre um tick e o próximo.
  for (const [id, c] of Object.entries(candidates)) {
    if (confirmed.has(c.digits)) delete candidates[id];
  }

  /** @type {Record<string, IdentityItemAttempt>} */
  const items = { ...document.items };
  for (const itemId of foundByItem.keys()) items[itemId] = { lastAttemptAt: attemptedAt, lastAttemptState: 'success' };
  for (const [itemId, state] of failures) {
    if (typeof state !== 'string' || !FAILURE_STATES.has(state)) throw new TypeError('failure state is invalid');
    items[itemId] = { lastAttemptAt: attemptedAt, lastAttemptState: /** @type {'unavailable'|'not-found'|'invalid'} */ (state) };
  }

  return { schemaVersion: SCHEMA_VERSION, candidates, items };
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createIdentityStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'identity-candidates', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {IdentityDocument} */
  function read() { return documents.ler(); }

  /** @param {IdentityBatch} batch */
  function mergeBatch(batch) {
    if (!isTimestamp(batch.attemptedAt)) throw new TypeError('attemptedAt must be a timestamp');
    documents.atualizar(document => mergedDocument(document, batch));
  }

  /** Aplica `change` à lista se o candidato existe. @param {string} id
   * @param {(candidates: Record<string, IdentityCandidate>) => void} change @returns {boolean} */
  function changeCandidate(id, change) {
    // Id desconhecido não grava nada.
    if (!read().candidates[id]) return false;
    let found = false;
    documents.atualizar(/** @param {IdentityDocument} document */ document => {
      found = Boolean(document.candidates[id]);
      if (!found) return document;
      const candidates = { ...document.candidates };
      change(candidates);
      return { ...document, candidates };
    });
    return found;
  }

  /** @param {string} id @returns {boolean} */
  function dismiss(id) {
    return changeCandidate(id, candidates => {
      candidates[id] = { ...candidates[id], dismissed: true, dismissedAt: new Date().toISOString() };
    });
  }

  /** @param {string} id @returns {boolean} */
  function remove(id) {
    return changeCandidate(id, candidates => { delete candidates[id]; });
  }

  return { filePath, read, mergeBatch, dismiss, remove, importarLegado: documents.importarLegado };
}

const identityStore = createIdentityStore();

module.exports = { createIdentityStore, identityStore, emptyDocument };
