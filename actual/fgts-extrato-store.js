'use strict';
// @ts-check
//
// Registro da última emissão do extrato do FGTS CONCILIADA por conta. Um extrato novo sem
// movimentação desde a importação anterior não deixa lançamento no razão, então a data de
// emissão não pode ser derivada só das marcas das transações — este documento guarda a emissão.
// Fica no banco do Actual+ (`lib/document-store.js`), que entra no snapshot diário.
//
// Documento: { schemaVersion: 1, contas: { [accountId]: { extratoEm: 'AAAA-MM-DD' } } }.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');
const dates = require('../lib/dates.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'fgts-extrato.json');

/** @param {unknown} v @returns {v is Record<string, any>} */
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v */
const isIso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && (() => { try { return dates.isoDate(dates.parseIso(v)) === v; } catch { return false; } })();

function emptyDocument() {
  return { schemaVersion: SCHEMA_VERSION, contas: {} };
}

/** Valida o documento e descarta conta com registro inválido. @param {unknown} doc
 * @returns {{schemaVersion: number, contas: Record<string, {extratoEm: string}>}} */
function normalizeDocument(doc) {
  if (!isRecord(doc) || doc.schemaVersion !== SCHEMA_VERSION || !isRecord(doc.contas)) {
    throw new TypeError('documento inválido');
  }
  /** @type {Record<string, {extratoEm: string}>} */ const contas = {};
  for (const [id, record] of Object.entries(doc.contas)) {
    if (id && isRecord(record) && isIso(record.extratoEm)) contas[id] = { extratoEm: record.extratoEm };
  }
  return { schemaVersion: SCHEMA_VERSION, contas };
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createFgtsExtratoStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'fgts-extrato', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning, migrar: normalizeDocument,
  });

  /** @returns {ReturnType<typeof normalizeDocument>} */
  function read() { return documents.ler(); }

  /** @param {string} accountId */
  function emissionOf(accountId) {
    return read().contas[accountId]?.extratoEm ?? null;
  }

  /** Grava a emissão conciliada da conta. Extrato anterior não volta a data para trás: o
   * registro guarda sempre a maior emissão. @param {string} accountId @param {string} extratoEm */
  function record(accountId, extratoEm) {
    if (!isIso(extratoEm)) throw new TypeError('extratoEm deve ser AAAA-MM-DD');
    let kept = extratoEm;
    documents.atualizar(/** @param {ReturnType<typeof normalizeDocument>} doc */ doc => {
      const current = doc.contas[accountId]?.extratoEm;
      if (current && current >= extratoEm) {
        kept = current;
        return doc;
      }
      return { schemaVersion: SCHEMA_VERSION, contas: { ...doc.contas, [accountId]: { extratoEm } } };
    });
    return kept;
  }

  return { filePath, read, emissionOf, record, importarLegado: documents.importarLegado };
}

const fgtsExtratoStore = createFgtsExtratoStore();

module.exports = { SCHEMA_VERSION, DEFAULT_FILE, createFgtsExtratoStore, fgtsExtratoStore };
