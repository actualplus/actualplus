'use strict';
// @ts-check
// pluggy/identity.js — documento do titular por item, API oficial da Pluggy.
// Greenfield: nenhum cliente lê /identity hoje (só um comentário citando o
// endpoint em pluggy/extract.js). 404 IDENTITY_NOT_FOUND é resposta válida —
// nem toda instituição conectada suporta o produto Identity.
//
// Conforme a documentação e os fixtures sintéticos, `document`,
// `documentType` e `taxNumber` moram no nível raiz. O código aceita CPF e CNPJ
// via `taxNumber`.
// `actual/identity.js` lê pelos nomes reais acima.

const { _ensureApiKey, _apiGet } = require('./api.js');
const { bancoPorCompe, compeDaIdentidade } = require('./compe.js');

/**
 * @param {string} itemId
 * @param {{timeoutMs?:number, noRetry?:boolean}} [options]
 * @returns {Promise<any|null>}
 */
async function fetchItemIdentity(itemId, options) {
  const apiKey = await _ensureApiKey();
  return _apiGet(apiKey, `/identity?itemId=${encodeURIComponent(itemId)}`, options);
}

/**
 * Código COMPE único da instituição da conexão pela identidade do item: só
 * `compeCode` das contas de `financialRelationships` é lido por
 * `compeDaIdentidade`. Falha, recusa ou ausência seguem sem código, sem lançar
 * e sem retentativa.
 * @param {string} itemId
 * @returns {Promise<string|null>}
 */
async function compeDaIdentidadeDoItem(itemId) {
  try {
    const bruto = await module.exports.fetchItemIdentity(itemId, { timeoutMs: 8_000, noRetry: true });
    return compeDaIdentidade(bruto);
  } catch {
    return null;
  }
}

/**
 * Nome da instituição da conexão pela identidade do item, resolvido pelo
 * catálogo vigente a partir do código COMPE.
 * @param {string} itemId
 * @returns {Promise<string|null>}
 */
async function bancoDaIdentidadeDoItem(itemId) {
  const compe = await compeDaIdentidadeDoItem(itemId);
  return compe ? bancoPorCompe(compe) : null;
}

module.exports = { fetchItemIdentity, compeDaIdentidadeDoItem, bancoDaIdentidadeDoItem };
