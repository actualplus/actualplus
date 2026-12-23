'use strict';
// @ts-check

// Lista de bancos do BCB em cache local: documento `bancos-bcb` do banco único.
// Guarda a última lista válida baixada do BCB e a data da última tentativa
// (inclusive falha), para o daemon não repetir o download antes de 30 dias.
// A leitura é síncrona porque `pluggy/compe.js` resolve nomes em qualquer tick.
const path = require('node:path');
const { CACHE_DIR } = require('./parameters.js');
const { createDocumentStore } = require('./document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(CACHE_DIR, 'bancos-bcb.json');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @typedef {{ispb:string, nomeReduzido:string, nomeExtenso:string}} BancoBcb
 * @typedef {{schemaVersion:number, tentadoEm:string|null, atualizadoEm:string|null,
 *   fonte:string|null, bancos:Record<string, BancoBcb>}} BancosBcbDocument */

/** @returns {BancosBcbDocument} */
function emptyDocument() {
  return { schemaVersion: SCHEMA_VERSION, tentadoEm: null, atualizadoEm: null, fonte: null, bancos: {} };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function isBancoEntry(value) {
  return isRecord(value)
    && typeof value.ispb === 'string'
    && typeof value.nomeReduzido === 'string' && value.nomeReduzido.trim() !== ''
    && typeof value.nomeExtenso === 'string';
}

/** @param {unknown} value */
function isDateOrNull(value) {
  return value === null || (typeof value === 'string' && ISO_DATE.test(value));
}

/** @param {unknown} value @returns {value is BancosBcbDocument} */
function isDocument(value) {
  return isRecord(value)
    && value.schemaVersion === SCHEMA_VERSION
    && (value.tentadoEm === null
      || (typeof value.tentadoEm === 'string' && Number.isFinite(Date.parse(value.tentadoEm))))
    && isDateOrNull(value.atualizadoEm)
    && (value.fonte === null || typeof value.fonte === 'string')
    && isRecord(value.bancos)
    && Object.entries(value.bancos).every(([codigo, banco]) => /^\d{3}$/.test(codigo) && isBancoEntry(banco));
}

/** @param {string} filePath @param {import('better-sqlite3').Database} [db] */
function _documents(filePath, db) {
  return createDocumentStore({
    nome: 'bancos-bcb', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath, db,
    onWarning: () => {},
    migrar: document => {
      if (!isDocument(document)) throw new TypeError('documento de bancos do BCB inválido');
      return document;
    },
  });
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database}} [options]
 *   `filePath` é o JSON legado */
function createBancosBcbStore({ filePath = DEFAULT_FILE, db } = {}) {
  const documents = _documents(filePath, db);
  /** @type {{marca:string, document:BancosBcbDocument}|null} */
  let memo = null;

  function _load() {
    try {
      const marca = documents.marca();
      if (memo && memo.marca === marca) return memo.document;
      const document = documents.ler();
      memo = { marca, document };
      return document;
    } catch { return emptyDocument(); }
  }

  /** @returns {BancosBcbDocument} */
  function read() { return _load(); }

  /** @param {BancosBcbDocument} document */
  function write(document) {
    if (!isDocument(document)) throw new TypeError('documento de bancos do BCB inválido');
    documents.gravar(document);
    memo = null;
    return document;
  }

  function importarLegado() { return documents.importarLegado(); }

  return { filePath, read, write, importarLegado };
}

const bancosBcbStore = createBancosBcbStore();

module.exports = { createBancosBcbStore, bancosBcbStore, emptyDocument, SCHEMA_VERSION };
