'use strict';
// @ts-check
// Sugestões de categoria já pedidas ao LLM, por id de transação. A mesma
// transação sem categoria aparece em todo tick completo do dia e em toda
// abertura da revisão em Transações; sem este cache ela era reclassificada a
// cada vez, com custo repetido e resposta que mudava de uma execução para a
// outra. Vale enquanto o valor e o texto da transação forem os mesmos; a
// validação contra o catálogo atual fica com quem lê (a categoria pode ter
// sido renomeada ou escondida depois).

const path = require('node:path');
const config = require('../../config/config.js');
const { createDocumentStore } = require('../../lib/document-store.js');

const SCHEMA_VERSION = 2;
/** A revisão cobre o mês corrente; passado disso a entrada não é mais lida. */
const MAX_AGE_DAYS = 45;
/** JSON legado, só para a importação única. */
const SUGGESTION_FILE = path.join(config.CACHE_DIR, 'llm-sugestoes.json');

/** @typedef {{fp: string, categoria: string|null, confianca: string, at: string,
 *   modelo?: string|null, versaoPrompt?: string|null, chamadaId?: string|null}} CachedSuggestion */
/** @typedef {{id: string, amount: number, description?: string, notes?: string, payee?: string}} SuggestionTxn */

/**
 * Texto que o modelo recebe: a descrição montada com o favorecido, quando há, ou
 * a nota. Entra na impressão digital, então uma resposta dada só com a nota
 * genérica da carteira deixa de valer quando o favorecido passa a ser enviado.
 * @param {SuggestionTxn} txn
 */
function describeTxn(txn) {
  return txn.description || txn.notes || txn.payee || '';
}

/** @param {SuggestionTxn} txn */
function _fingerprint(txn) {
  return `${txn.amount}|${describeTxn(txn)}`;
}

let unreadable = false;
const SUGGESTION_DOCUMENT = {
  nome: 'llm-sugestoes', versao: SCHEMA_VERSION,
  padrao: () => ({ schemaVersion: SCHEMA_VERSION, items: {} }),
  migrar: (document, versaoAntiga = SCHEMA_VERSION) => {
    const aceita = versaoAntiga === 1 || versaoAntiga === SCHEMA_VERSION;
    if (!aceita || typeof document?.items !== 'object' || document.items === null) {
      throw new TypeError('formato desconhecido');
    }
    return { schemaVersion: SCHEMA_VERSION, items: document.items };
  },
  onWarning: () => { unreadable = true; },
};
const documents = createDocumentStore({ ...SUGGESTION_DOCUMENT, arquivoLegado: SUGGESTION_FILE });

/**
 * Sugestões gravadas. Sem documento é cache vazio; documento ilegível lança, e
 * quem chama decide (avisa e segue sem cache).
 * @returns {Record<string, CachedSuggestion>}
 */
function readSuggestions() {
  unreadable = false;
  const { items } = documents.ler();
  if (unreadable) throw new TypeError('llm-sugestoes: formato desconhecido');
  return items;
}

/** @param {Record<string, CachedSuggestion>} items @param {SuggestionTxn} txn @returns {CachedSuggestion|null} */
function lookupSuggestion(items, txn) {
  const entry = items[txn.id];
  return entry && entry.fp === _fingerprint(txn) ? entry : null;
}

/**
 * Grava as respostas novas, em `items` (mutado) e no banco, e poda o que passou
 * de `MAX_AGE_DAYS`. O que outro processo gravou entretanto é preservado.
 * A chamada original é guardada só como identificador: um hit de cache continua
 * atribuível ao modelo/versão do prompt sem repetir o uso na consulta.
 * @param {Record<string, CachedSuggestion>} items
 * @param {Array<{txn: SuggestionTxn, categoria: string|null, confianca: string,
 *   modelo?: string|null, versaoPrompt?: string|null, chamadaId?: string|null}>} answered
 * @param {Date} [now]
 */
function saveSuggestions(items, answered, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  for (const { txn, categoria, confianca, modelo, versaoPrompt, chamadaId } of answered) {
    items[txn.id] = { fp: _fingerprint(txn), categoria, confianca, at: today,
      ...(modelo ? { modelo } : {}), ...(versaoPrompt ? { versaoPrompt } : {}),
      ...(chamadaId ? { chamadaId } : {}) };
  }
  const oldest = new Date(now.getTime() - MAX_AGE_DAYS * 86400000).toISOString().slice(0, 10);
  const expired = (/** @type {CachedSuggestion} */ entry) => !entry || entry.at < oldest;
  for (const [id, entry] of Object.entries(items)) if (expired(entry)) delete items[id];
  documents.atualizar(document => {
    const merged = Object.entries({ ...document.items, ...items }).filter(([, entry]) => !expired(entry));
    return { schemaVersion: SCHEMA_VERSION, items: Object.fromEntries(merged) };
  });
}

module.exports = {
  describeTxn, readSuggestions, lookupSuggestion, saveSuggestions,
  SUGGESTION_FILE, SUGGESTION_DOCUMENT,
};
