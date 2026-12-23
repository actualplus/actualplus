'use strict';
// @ts-check
const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'consent-health.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'not-found', 'invalid']);
const FAILURE_STATES = new Set(['unavailable', 'not-found', 'invalid']);
const CONSENT_STATES = new Set(['connected', 'login-error', 'outdated', 'consent-expiring', 'consent-expired', 'revoked', 'no-consent', 'error',
  'authorization-expiring', 'authorization-expired', 'updating', 'waiting-user-input']);
const STATUS_KEYS = ['itemId', 'institutionName', 'state', 'products', 'expiresAt', 'revokedAt', 'sourceUpdatedAt'];
// Acrescentados depois: documento gravado sem eles continua válido.
const OPTIONAL_STATUS_KEYS = ['authorizationExpiresAt', 'staleProducts'];

function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, items: {} }; }

function isRecord(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

/** @param {unknown} value @returns {value is string} */
function isTimestamp(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value));
}

/** @param {Record<string, unknown>} value @param {string[]} keys @returns {boolean} */
function hasOnlyKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every(key => keys.includes(key));
}

/** @param {unknown} value @returns {value is StaleProduct} */
function isStaleProduct(value) {
  if (!isRecord(value)) return false;
  const v = /** @type {Record<string, unknown>} */ (value);
  return hasOnlyKeys(v, ['product', 'lastUpdatedAt']) && typeof v.product === 'string' && v.product !== ''
    && (v.lastUpdatedAt === null || isTimestamp(v.lastUpdatedAt));
}

/** @param {unknown} value @returns {value is ConsentStatus} */
function isStoredConsentStatus(value) {
  if (!isRecord(value)) return false;
  const v = /** @type {Record<string, unknown>} */ (value);
  if (!hasOnlyKeys(v, [...STATUS_KEYS, ...OPTIONAL_STATUS_KEYS.filter(key => key in v)])) return false;
  if (v.authorizationExpiresAt != null && !isTimestamp(v.authorizationExpiresAt)) return false;
  if (v.staleProducts !== undefined && !(Array.isArray(v.staleProducts) && v.staleProducts.every(isStaleProduct))) return false;
  if (typeof v.itemId !== 'string' || !v.itemId) return false;
  if (typeof v.institutionName !== 'string' || !v.institutionName) return false;
  if (typeof v.state !== 'string' || !CONSENT_STATES.has(v.state)) return false;
  if (!Array.isArray(v.products) || !v.products.every(p => typeof p === 'string')) return false;
  if (v.expiresAt !== null && !isTimestamp(v.expiresAt)) return false;
  if (v.revokedAt !== null && !isTimestamp(v.revokedAt)) return false;
  if (!isTimestamp(v.sourceUpdatedAt)) return false;
  return true;
}

/** @param {unknown} value @returns {value is ConsentHealthEntry} */
function isEntry(value) {
  if (!isRecord(value)) return false;
  const v = /** @type {Record<string, unknown>} */ (value);
  if (!hasOnlyKeys(v, ['status', 'lastAttemptAt', 'lastAttemptState'])) return false;
  if (v.status !== null && !isStoredConsentStatus(v.status)) return false;
  if (v.lastAttemptAt !== null && !isTimestamp(v.lastAttemptAt)) return false;
  if (typeof v.lastAttemptState !== 'string' || !ATTEMPT_STATES.has(v.lastAttemptState)) return false;
  return true;
}

/** @param {unknown} value @returns {value is ConsentHealthDocument} */
function isDocument(value) {
  if (!isRecord(value)) return false;
  const v = /** @type {Record<string, unknown>} */ (value);
  if (!hasOnlyKeys(v, ['schemaVersion', 'items'])) return false;
  if (v.schemaVersion !== SCHEMA_VERSION) return false;
  if (!isRecord(v.items)) return false;
  const items = /** @type {Record<string, unknown>} */ (v.items);
  return Object.entries(items).every(([itemId, entry]) =>
    itemId !== '' && isEntry(entry));
}

/** @param {ConsentStatus} status @returns {ConsentStatus} */
function storedConsentStatus(status) {
  if (!isRecord(status)) {
    throw new TypeError('status must be a ConsentStatus');
  }
  const s = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (status));
  const candidate = {
    itemId: s.itemId,
    institutionName: s.institutionName,
    state: s.state,
    products: s.products,
    expiresAt: s.expiresAt,
    revokedAt: s.revokedAt,
    sourceUpdatedAt: s.sourceUpdatedAt,
    authorizationExpiresAt: s.authorizationExpiresAt ?? null,
    staleProducts: s.staleProducts ?? [],
  };
  if (!isStoredConsentStatus(candidate)) throw new TypeError('status is invalid');
  return /** @type {ConsentStatus} */ (candidate);
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createConsentHealthStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'consent-health', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {ConsentHealthDocument} */
  function read() { return documents.ler(); }

  /** @param {{attemptedAt: string, successes: Map<string, ConsentStatus>, failures: Map<string, string>}} batch */
  function recordBatch({ attemptedAt, successes, failures }) {
    documents.atualizar(/** @param {ConsentHealthDocument} document */ document => {
      /** @type {ConsentHealthDocument} */
      const merged = { schemaVersion: SCHEMA_VERSION, items: { ...document.items } };
      for (const [itemId, status] of successes) {
        merged.items[itemId] = { status: storedConsentStatus(status), lastAttemptAt: attemptedAt, lastAttemptState: 'success' };
      }
      for (const [itemId, state] of failures) {
        if (typeof state !== 'string' || !FAILURE_STATES.has(state)) throw new TypeError('failure state is invalid');
        merged.items[itemId] = {
          status: document.items[itemId]?.status || null,
          lastAttemptAt: attemptedAt, lastAttemptState: /** @type {'unavailable'|'not-found'|'invalid'} */ (state),
        };
      }
      return merged;
    });
  }

  /**
   * Remove do documento os itens fora de `liveItemIds`. Lista vazia não poda
   * nada: sem catálogo não há como saber o que saiu.
   * @param {Iterable<string>} liveItemIds
   * @returns {string[]} ids removidos
   */
  function pruneTo(liveItemIds) {
    const live = new Set(liveItemIds);
    if (live.size === 0) return [];
    /** @type {string[]} */
    const removed = [];
    documents.atualizar(/** @param {ConsentHealthDocument} document */ document => {
      removed.length = 0;
      /** @type {ConsentHealthDocument['items']} */
      const items = {};
      for (const [itemId, entry] of Object.entries(document.items)) {
        if (live.has(itemId)) items[itemId] = entry;
        else removed.push(itemId);
      }
      return removed.length === 0 ? document : { schemaVersion: SCHEMA_VERSION, items };
    });
    return removed;
  }

  return { filePath, read, recordBatch, pruneTo, importarLegado: documents.importarLegado };
}

const consentHealthStore = createConsentHealthStore();

module.exports = { createConsentHealthStore, consentHealthStore, emptyDocument };
