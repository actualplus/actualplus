'use strict';
// @ts-check

// Espelha `bills-store.js`: validação estrutural completa na leitura E na escrita
// (`write` lança em vez de gravar um documento que a leitura seguinte rejeitaria
// em silêncio).
const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'indicadores.json');
const ATTEMPT_STATES = new Set(['success', 'partial', 'unavailable']);

/** @returns {IndicadoresDocument} */
function emptyDocument() {
  return { schemaVersion: SCHEMA_VERSION, updatedAt: null, lastAttemptAt: null, lastAttemptState: null, series: {} };
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function isTimestamp(value) {
  return value === null || (typeof value === 'string' && value !== '' && Number.isFinite(Date.parse(value)));
}

/** @param {unknown} value @returns {value is IndicadorPoint} */
function isPoint(value) {
  return isRecord(value)
    && typeof value.refDate === 'string'
    && typeof value.value === 'number' && Number.isFinite(value.value) && isOptionalDay(value.firstSeen);
}

/** Data YYYY-MM-DD opcional (documento anterior à validade não tem o campo).
 * @param {unknown} value */
function isOptionalDay(value) {
  return value === undefined || value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

/** @param {unknown} value @returns {value is IndicadorSerie} */
function isSerie(value) {
  return isRecord(value)
    && (value.value === null || (typeof value.value === 'number' && Number.isFinite(value.value)))
    && (value.refDate === null || typeof value.refDate === 'string')
    && (value.prevValue === null || (typeof value.prevValue === 'number' && Number.isFinite(value.prevValue)))
    && (value.prevRefDate === null || typeof value.prevRefDate === 'string')
    && Array.isArray(value.history) && value.history.every(isPoint)
    && typeof value.available === 'boolean'
    && ['nextEvent', 'nextUpdate', 'staleAfter', 'firstSeen', 'historyAt'].every(key => isOptionalDay(value[key]))
    && ['alertRef', 'alertFrom'].every(key => value[key] == null || (typeof value[key] === 'number' && Number.isFinite(value[key])))
    && isOptionalDay(value.alertRefDate)
    && (value.readAt === undefined || isTimestamp(value.readAt));
}

/** @param {unknown} value @returns {value is IndicadoresDocument} */
function isDocument(value) {
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION || !isRecord(value.series)) return false;
  if (!isTimestamp(value.updatedAt) || !isTimestamp(value.lastAttemptAt)) return false;
  if (value.lastAttemptState !== null && !ATTEMPT_STATES.has(value.lastAttemptState)) return false;
  return Object.values(value.series).every(isSerie);
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createIndicadoresStore({ filePath = DEFAULT_FILE, db, onWarning = () => {} } = {}) {
  const invalid = () => onWarning('Cache de indicadores inválido; usando cache vazio');
  const documents = createDocumentStore({
    nome: 'indicadores', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath, db,
    onWarning: invalid,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {IndicadoresDocument} */
  function read() {
    try { return documents.ler(); }
    catch {
      invalid();
      return emptyDocument();
    }
  }

  /** @param {IndicadoresDocument} document */
  function write(document) {
    if (!isDocument(document)) throw new TypeError('indicadores document is invalid');
    try { documents.gravar(document); }
    catch (error) { onWarning('Não foi possível persistir indicadores'); throw error; }
    return document;
  }

  /** Muda a cada gravação, sem ler o documento. */
  function stamp() { return documents.marca(); }

  return { filePath, read, write, stamp };
}

const indicadoresStore = createIndicadoresStore();

module.exports = { createIndicadoresStore, indicadoresStore, emptyDocument, SCHEMA_VERSION };
