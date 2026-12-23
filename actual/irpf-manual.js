'use strict';
// @ts-check
//
// Campos manuais do ajuste anual do IRPF: o que NÃO vem do holerite (outras rendas, despesas médicas,
// instrução por beneficiário, dependentes). Um registro por ano-calendário, tudo em centavos inteiros ≥ 0.
// Fica no banco do Actual+ (`lib/document-store.js`). `educacao` é [titular, dependente 1, ...]; total único antigo migra como titular.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'irpf-manual.json');
const CENTS_FIELDS = ['outrasRendas', 'irrfOutrasRendas', 'despesasMedicas'];

/** @typedef {{outrasRendas: number, irrfOutrasRendas: number, despesasMedicas: number, educacao: number[], dependentes: number|null}} IrpfManual */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isRecord = v => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v */
const isCents = v => Number.isSafeInteger(v) && /** @type {number} */ (v) >= 0;

/** Normaliza e valida um registro; devolve `null` se algum campo é inválido. @param {unknown} input @returns {IrpfManual|null} */
function normalize(input) {
  if (!isRecord(input)) return null;
  /** @type {Record<string, any>} */ const out = {};
  for (const f of CENTS_FIELDS) {
    const v = input[f] ?? 0;
    if (!isCents(v)) return null;
    out[f] = v;
  }
  const educacao = input.educacao ?? 0;
  const pessoas = Array.isArray(educacao) ? educacao : [educacao];
  if (!pessoas.length || pessoas.length > 21 || !pessoas.every(isCents)) return null;
  out.educacao = [...pessoas];
  const deps = input.dependentes ?? null;
  if (deps !== null && !(Number.isSafeInteger(deps) && deps >= 0 && deps <= 20)) return null;
  out.dependentes = deps;
  return /** @type {IrpfManual} */ (out);
}

/** Valida e normaliza o documento: total único antigo de instrução vira despesa do titular.
 * @param {unknown} doc @returns {{schemaVersion: number, anos: Record<string, IrpfManual>}} */
function normalizeDocument(doc) {
  if (!isRecord(doc) || doc.schemaVersion !== SCHEMA_VERSION || !isRecord(doc.anos)
    || !Object.entries(doc.anos).every(([y, v]) => /^\d{4}$/.test(y) && normalize(v))) {
    throw new TypeError('documento inválido');
  }
  const anos = Object.fromEntries(Object.entries(doc.anos).map(([y, v]) => [y, normalize(v)]));
  return { schemaVersion: SCHEMA_VERSION, anos: /** @type {Record<string, IrpfManual>} */ (anos) };
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createIrpfManualStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'irpf-manual', versao: SCHEMA_VERSION, arquivoLegado: filePath, db, onWarning,
    padrao: () => ({ schemaVersion: SCHEMA_VERSION, anos: {} }), migrar: normalizeDocument,
  });

  /** @returns {ReturnType<typeof normalizeDocument>} */
  function read() { return documents.ler(); }

  /** @param {number|string} year @returns {IrpfManual|null} */
  function get(year) { return read().anos[String(year)] ?? null; }

  /** Grava o registro do ano. Lança `RangeError` se algum campo é inválido.
   * @param {number|string} year @param {unknown} input */
  function save(year, input) {
    const record = normalize(input);
    if (!record || !/^\d{4}$/.test(String(year))) throw new RangeError('campos do IRPF inválidos');
    documents.atualizar(/** @param {ReturnType<typeof normalizeDocument>} doc */ doc =>
      ({ schemaVersion: SCHEMA_VERSION, anos: { ...doc.anos, [String(year)]: record } }));
    return record;
  }
  return { filePath, read, get, save, importarLegado: documents.importarLegado };
}

const irpfManualStore = createIrpfManualStore();

module.exports = { createIrpfManualStore, irpfManualStore, normalize };
