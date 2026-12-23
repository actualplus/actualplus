'use strict';
// @ts-check

// Disk storage is deliberately separate from the profile domain. It retains
// only normalized financial facts and attempt state; raw Pluggy payloads and
// account identifiers that are unnecessary for resolution never reach disk.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'financial-profiles.json');
const ATTEMPT_STATES = new Set(['success', 'unavailable', 'not-found', 'invalid']);

/** @returns {FinancialProfileDocument} */
function emptyDocument() {
  return { schemaVersion: SCHEMA_VERSION, accounts: {} };
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function isTimestamp(value) {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value));
}

/** @param {unknown} value */
function isCurrency(value) {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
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
function isCreditLine(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['consolidationType', 'creditLineLimitType', 'limitAmount', 'usedAmount', 'currencyCode'])
    && (value.consolidationType === null || typeof value.consolidationType === 'string')
    && (value.creditLineLimitType === null || typeof value.creditLineLimitType === 'string')
    && isCents(value.limitAmount)
    && isCents(value.usedAmount)
    && (value.currencyCode === null || isCurrency(value.currencyCode));
}

/** @param {unknown} value @returns {value is StoredFinancialProfile} */
function isStoredProfile(value) {
  if (!isRecord(value)
    || !hasOnlyKeys(value, [
      'schemaVersion', 'actualAccountId', 'collectedAt', 'sourceUpdatedAt', 'source',
      'kind', 'currency', 'overdraft', 'creditCard',
    ])
    || value.schemaVersion !== SCHEMA_VERSION
    || typeof value.actualAccountId !== 'string' || !value.actualAccountId
    || !isTimestamp(value.collectedAt) || !isTimestamp(value.sourceUpdatedAt)
    || value.source !== 'pluggy'
    || (value.kind !== 'bank' && value.kind !== 'credit-card')
    || !isCurrency(value.currency)) return false;

  const overdraft = value.overdraft;
  const creditCard = value.creditCard;
  if (overdraft !== null && (!isRecord(overdraft)
    || !hasOnlyKeys(overdraft, ['contracted', 'used', 'unarranged'])
    || !isCents(overdraft.contracted) || !isCents(overdraft.used) || !isCents(overdraft.unarranged))) return false;
  if (creditCard !== null && (!isRecord(creditCard)
    || !hasOnlyKeys(creditCard, ['totalLimit', 'availableLimit', 'usedLimit', 'flexible', 'customizedLimit', 'lines'])
    || !isCents(creditCard.totalLimit) || !isCents(creditCard.availableLimit)
    || !isCents(creditCard.usedLimit) || typeof creditCard.flexible !== 'boolean'
    || !isCents(creditCard.customizedLimit) || !Array.isArray(creditCard.lines)
    || !creditCard.lines.every(isCreditLine))) return false;
  return (value.kind === 'bank' && overdraft !== null && creditCard === null)
    || (value.kind === 'credit-card' && overdraft === null && creditCard !== null);
}

/** @param {unknown} value @returns {value is FinancialProfileEntry} */
function isEntry(value) {
  return isRecord(value)
    && hasOnlyKeys(value, ['profile', 'lastAttemptAt', 'lastAttemptState'])
    && (value.profile === null || isStoredProfile(value.profile))
    && (value.lastAttemptAt === null || isTimestamp(value.lastAttemptAt))
    && typeof value.lastAttemptState === 'string' && ATTEMPT_STATES.has(value.lastAttemptState);
}

/** @param {unknown} value @returns {value is FinancialProfileDocument} */
function isDocument(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'accounts'])
    || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.accounts)) return false;
  return Object.entries(value.accounts).every(([actualAccountId, entry]) =>
    actualAccountId !== '' && isEntry(entry)
      && (entry.profile === null || entry.profile.actualAccountId === actualAccountId));
}

/** @param {FinancialProfile} profile @param {string} actualAccountId @returns {StoredFinancialProfile} */
function storedProfile(profile, actualAccountId) {
  if (!isRecord(profile) || profile.actualAccountId !== actualAccountId) {
    throw new TypeError('profile must belong to its Actual account');
  }
  const candidate = {
    schemaVersion: profile.schemaVersion,
    actualAccountId: profile.actualAccountId,
    collectedAt: profile.collectedAt,
    sourceUpdatedAt: profile.sourceUpdatedAt,
    source: profile.source,
    kind: profile.kind,
    currency: profile.currency,
    overdraft: profile.overdraft === null ? null : {
      contracted: profile.overdraft?.contracted,
      used: profile.overdraft?.used,
      unarranged: profile.overdraft?.unarranged,
    },
    creditCard: profile.creditCard === null ? null : {
      totalLimit: profile.creditCard?.totalLimit,
      availableLimit: profile.creditCard?.availableLimit,
      usedLimit: profile.creditCard?.usedLimit,
      flexible: profile.creditCard?.flexible,
      customizedLimit: profile.creditCard?.customizedLimit,
      lines: profile.creditCard?.lines.map(line => ({
        consolidationType: line.consolidationType,
        creditLineLimitType: line.creditLineLimitType,
        limitAmount: line.limitAmount,
        usedAmount: line.usedAmount,
        currencyCode: line.currencyCode,
      })),
    },
  };
  if (!isStoredProfile(candidate)) throw new TypeError('profile is invalid');
  return candidate;
}

/**
 * Applies one collection attempt to an already-read document without touching
 * disk.  Keeping this merge pure lets dry-run and the persistent store share
 * exactly the same last-valid semantics.
 *
 * @param {FinancialProfileDocument} document
 * @param {{attemptedAt: string, successes: Map<string, FinancialProfile>, failures: Map<string, 'not-found'|'unavailable'|'invalid'>}} batch
 * @returns {FinancialProfileDocument}
 */
function mergeFinancialProfileBatch(document, { attemptedAt, successes, failures }) {
  if (!isDocument(document)) throw new TypeError('document is invalid');
  if (!isTimestamp(attemptedAt)) throw new TypeError('attemptedAt must be a timestamp');
  if (!(successes instanceof Map) || !(failures instanceof Map)) throw new TypeError('batch maps are required');
  for (const actualAccountId of successes.keys()) {
    if (typeof actualAccountId !== 'string' || !actualAccountId || failures.has(actualAccountId)) {
      throw new TypeError('success and failure account IDs must not overlap');
    }
  }
  for (const [actualAccountId, state] of failures) {
    if (typeof actualAccountId !== 'string' || !actualAccountId || !['not-found', 'unavailable', 'invalid'].includes(state)) {
      throw new TypeError('failure state is invalid');
    }
  }

  /** @type {FinancialProfileDocument} */
  const merged = { schemaVersion: SCHEMA_VERSION, accounts: { ...document.accounts } };
  for (const [actualAccountId, profile] of successes) {
    merged.accounts[actualAccountId] = {
      profile: storedProfile(profile, actualAccountId),
      lastAttemptAt: attemptedAt,
      lastAttemptState: 'success',
    };
  }
  for (const [actualAccountId, state] of failures) {
    merged.accounts[actualAccountId] = {
      profile: document.accounts[actualAccountId]?.profile || null,
      lastAttemptAt: attemptedAt,
      lastAttemptState: state,
    };
  }
  return merged;
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createFinancialProfileStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'financial-profiles', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {FinancialProfileDocument} */
  function read() { return documents.ler(); }

  /** @param {{attemptedAt: string, successes: Map<string, FinancialProfile>, failures: Map<string, 'not-found'|'unavailable'|'invalid'>}} batch */
  function recordBatch(batch) {
    documents.atualizar(document => mergeFinancialProfileBatch(document, batch));
  }

  return { filePath, read, recordBatch, importarLegado: documents.importarLegado };
}

const financialProfileStore = createFinancialProfileStore();

module.exports = {
  createFinancialProfileStore, financialProfileStore, emptyDocument, mergeFinancialProfileBatch,
};
