'use strict';
// @ts-check

// Projeções EMITIDAS, uma por orçamento e mês: o que a projeção dizia quando
// saiu, para comparar depois com o realizado. O backtest reconstrói o passado
// com os dados de hoje; isto guarda o que de fato foi mostrado, e um sync não
// recupera. A primeira projeção válida do mês fica — repetir não regrava, e
// corrigir lançamento depois não muda o que foi projetado. Registro de ausência
// (a leitura falhou) cede lugar à primeira projeção válida.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
/** Meses guardados, contados do mês da projeção mais nova. */
const KEEP_MONTHS = 24;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'projecoes-emitidas.json');

/**
 * @typedef {{id: string, kind: 'expense'|'contribution'|'income', values: number[],
 *   budget: Array<number|null>, source: string[]}} ForecastCategory
 * @typedef {{kind: 'schedule'|'future-transaction', id: string, originalDueDate: string,
 *   date: string, amount: number, categoryId: string|null}} ForecastEvent
 * @typedef {{budgetId: string, month: string, emittedAt: string, asOf: string,
 *   origin: 'opening'|'mid-month', appVersion: string, formatVersion: number}} ForecastHeader
 * @typedef {ForecastHeader & {budgetMode: string, months: number[],
 *   categories: ForecastCategory[], events: ForecastEvent[]}} EmittedForecast
 * @typedef {ForecastHeader & {absent: string}} AbsentForecast
 * @typedef {{schemaVersion: 1, forecasts: Record<string, EmittedForecast|AbsentForecast>}} ForecastsDocument
 */

/** @param {unknown} value */
function isHeader(value) {
  const r = /** @type {any} */ (value);
  return r !== null && typeof r === 'object' && typeof r.budgetId === 'string'
    && /^\d{4}-\d{2}$/.test(r.month) && Number.isFinite(Date.parse(r.emittedAt))
    && /^\d{4}-\d{2}-\d{2}$/.test(r.asOf) && (r.origin === 'opening' || r.origin === 'mid-month')
    && typeof r.appVersion === 'string' && Number.isSafeInteger(r.formatVersion);
}

/** @param {unknown} value @returns {value is EmittedForecast|AbsentForecast} */
function isRecord(value) {
  if (!isHeader(value)) return false;
  const r = /** @type {any} */ (value);
  if (typeof r.absent === 'string') return r.absent.length > 0;
  return typeof r.budgetMode === 'string' && Array.isArray(r.months) && r.months.length > 0
    && r.months.every(Number.isSafeInteger) && Array.isArray(r.categories) && Array.isArray(r.events)
    && r.categories.every((/** @type {any} */ c) => typeof c.id === 'string'
      && [c.values, c.budget, c.source].every(list => Array.isArray(list) && list.length === r.months.length));
}

/** @param {unknown} value @returns {value is ForecastsDocument} */
function isDocument(value) {
  const d = /** @type {any} */ (value);
  return d !== null && typeof d === 'object' && d.schemaVersion === SCHEMA_VERSION
    && d.forecasts !== null && typeof d.forecasts === 'object'
    && Object.values(d.forecasts).every(isRecord);
}

/** @param {string} budgetId @param {string} month `AAAA-MM` */
function forecastKey(budgetId, month) {
  return `${budgetId}:${month}`;
}

/** Mês `AAAA-MM` que fica `count` meses antes de `month`.
 * @param {string} month @param {number} count */
function monthsBefore(month, count) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 - count;
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
}

/** Ausência nunca troca uma projeção, e a primeira projeção válida troca a ausência.
 * @param {EmittedForecast|AbsentForecast|undefined} previous
 * @param {EmittedForecast|AbsentForecast} next */
function keepsPrevious(previous, next) {
  return previous !== undefined && (!('absent' in previous) || 'absent' in next);
}

/** Documento com o registro novo, sem os meses fora da janela guardada.
 * @param {ForecastsDocument} document @param {EmittedForecast|AbsentForecast} record
 * @returns {ForecastsDocument} */
function withForecast(document, record) {
  const oldest = monthsBefore(record.month, KEEP_MONTHS - 1);
  /** @type {ForecastsDocument['forecasts']} */
  const forecasts = {};
  for (const [k, value] of Object.entries(document.forecasts)) {
    if (value.month >= oldest) forecasts[k] = value;
  }
  forecasts[forecastKey(record.budgetId, record.month)] = record;
  return { schemaVersion: SCHEMA_VERSION, forecasts };
}

/** @returns {ForecastsDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, forecasts: {} }; }

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createEmittedForecastStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'projecoes-emitidas', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('invalid cache document');
      return document;
    },
  });

  /** @returns {ForecastsDocument} documento vazio enquanto nada foi gravado */
  function read() { return documents.ler(); }

  /** @param {string} budgetId @param {string} month @returns {EmittedForecast|AbsentForecast|null} */
  function get(budgetId, month) {
    return read().forecasts[forecastKey(budgetId, month)] || null;
  }

  /**
   * Grava a projeção do mês se ainda não há uma válida.
   * @param {EmittedForecast|AbsentForecast} record
   * @returns {'recorded'|'kept'}
   */
  function record(record) {
    if (!isRecord(record)) throw new TypeError('emitted forecast is invalid');
    const key = forecastKey(record.budgetId, record.month);
    // Repetir é o caso comum (cada abertura da página): não grava.
    if (keepsPrevious(read().forecasts[key], record)) return 'kept';
    /** @type {'recorded'|'kept'} */
    let outcome = 'recorded';
    documents.atualizar(/** @param {ForecastsDocument} document */ document => {
      if (!keepsPrevious(document.forecasts[key], record)) return withForecast(document, record);
      outcome = 'kept';
      return document;
    });
    return outcome;
  }

  return { filePath, read, get, record, importarLegado: documents.importarLegado };
}

const emittedForecastStore = createEmittedForecastStore();

module.exports = { createEmittedForecastStore, emittedForecastStore, KEEP_MONTHS };
