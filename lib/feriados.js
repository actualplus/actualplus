'use strict';
// @ts-check

// Feriados nacionais oficiais (ANBIMA) em cache: documento `feriados` do banco
// único, um ano por chave. A leitura é SÍNCRONA porque `dates.isBusinessDay` é síncrono e chamado
// em todo canto (gates, faturas, guarda de saldo, indicadores). Sem dependência
// de `lib/utils.js`: `utils` importa `dates`, que importa este módulo. A busca
// na ANBIMA mora em `integrations/anbima/feriados.js` e só a fase `feriados` do
// tick completo a chama; é ela que avisa quando um ano fica sem lista oficial.
const path = require('node:path');
const { CACHE_DIR } = require('./parameters.js');
const { createDocumentStore } = require('./document-store.js');

const SCHEMA_VERSION = 2;
const DEFAULT_FILE = path.join(CACHE_DIR, 'feriados.json');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @returns {FeriadosDocument} */
function emptyDocument() {
  return { schemaVersion: SCHEMA_VERSION, years: {} };
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {string} year @param {unknown} holiday */
function isHoliday(year, holiday) {
  return isRecord(holiday)
    && typeof holiday.date === 'string' && ISO_DATE.test(holiday.date) && holiday.date.startsWith(`${year}-`)
    && typeof holiday.name === 'string' && holiday.name.trim() !== '';
}

/** @param {string} year @param {unknown} entry */
function isYearEntry(year, entry) {
  return isRecord(entry)
    && typeof entry.fetchedAt === 'string' && Number.isFinite(Date.parse(entry.fetchedAt))
    && Array.isArray(entry.dates) && entry.dates.length > 0
    && entry.dates.every(holiday => isHoliday(year, holiday));
}

/** @param {unknown} value @returns {value is FeriadosDocument} */
function isDocument(value) {
  return isRecord(value) && value.schemaVersion === SCHEMA_VERSION && isRecord(value.years)
    && Object.entries(value.years).every(([year, entry]) => /^\d{4}$/.test(year) && isYearEntry(year, entry));
}

/** @param {string} filePath @param {import('better-sqlite3').Database} [db] */
function _documents(filePath, db) {
  return createDocumentStore({
    nome: 'feriados', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath, db,
    // Cache que se refaz sozinho: quem avisa é a fase `feriados`.
    onWarning: () => {},
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('documento de feriados inválido');
      return document;
    },
  });
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database}} [options]
 *   `filePath` é o JSON legado */
function createFeriadosStore({ filePath = DEFAULT_FILE, db } = {}) {
  const documents = _documents(filePath, db);
  /** @type {{marca:string, document:FeriadosDocument, years:Map<string, {names:Map<string, string>, dates:Set<string>}>}|null} */
  let memo = null;

  /** Documento ausente, ilegível ou inválido (inclusive a versão 1, só com datas)
   * lê como vazio: o ano cai na lista fixa e a fase `feriados` rebusca e regrava. */
  function _load() {
    try {
      const marca = documents.marca();
      if (memo && memo.marca === marca) return memo;
      memo = { marca, document: documents.ler(), years: new Map() };
      return memo;
    } catch { return { document: emptyDocument(), years: new Map() }; }
  }

  /** Feriados do ano (data → nome, e o conjunto de datas), ou `null` quando o
   * cache não tem o ano.
   * @param {number|string} year @returns {{names:Map<string, string>, dates:Set<string>}|null} */
  function _year(year) {
    const loaded = _load();
    const key = String(year);
    const entry = loaded.document.years[key];
    if (!entry) return null;
    let cached = loaded.years.get(key);
    if (!cached) {
      const names = new Map(entry.dates.map(holiday => [holiday.date, holiday.name]));
      cached = { names, dates: new Set(names.keys()) };
      loaded.years.set(key, cached);
    }
    return cached;
  }

  /** @returns {FeriadosDocument} */
  function read() { return _load().document; }

  /**
   * Feriados oficiais do ano, ou `null` quando o cache não tem o ano.
   * @param {number} year @returns {Set<string>|null}
   */
  function officialHolidays(year) {
    return _year(year)?.dates ?? null;
  }

  /**
   * Nome do feriado oficial na data, ou `null` (dia comum ou ano fora do cache —
   * a lista fixa de `lib/dates.js` não tem nome e não marca nada).
   * @param {string} iso YYYY-MM-DD @returns {string|null}
   */
  function holidayName(iso) {
    return _year(iso.slice(0, 4))?.names.get(iso) ?? null;
  }

  /** @param {FeriadosDocument} document */
  function write(document) {
    if (!isDocument(document)) throw new TypeError('documento de feriados inválido');
    documents.gravar(document);
    memo = null;
    return document;
  }

  return { filePath, read, write, officialHolidays, holidayName };
}

const feriadosStore = createFeriadosStore();

module.exports = { createFeriadosStore, feriadosStore, emptyDocument, SCHEMA_VERSION };
