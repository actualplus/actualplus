'use strict';
// @ts-check
// pluggy/consents.js — status de item e consentimentos concedidos, API oficial
// da Pluggy. Greenfield: nenhum dos dois endpoints tinha cliente antes do P1.
//
// Cada banco tem dois itens: o ORIGINAL, do Meu Pluggy, que o catálogo lista, e o
// ESPELHO (conector MeuPluggy), que guarda a autorização da aplicação, válida por um
// ano. Só o espelho traz `consentExpiresAt` (no original é null); só o original traz
// `statusDetail` (o espelho diz SUCCESS quando o original é PARTIAL_SUCCESS).

const { _ensureApiKey, _apiGet } = require('./api.js');

/** Produtos de `statusDetail` que o sistema consome. */
const PRODUCTS = ['accounts', 'creditCards', 'transactions', 'investments', 'loans'];
const AUTHORIZATION_EXPIRED = 'USER_AUTHORIZATION_EXPIRED';

/** @param {unknown} value @returns {string|null} */
function _timestampOrNull(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

/** Produtos que a última execução não atualizou (`isUpdated: false`). `isUpdated: true`
 * com aviso fica de fora: permissão não concedida é estado normal de corretora.
 * @param {any} statusDetail @returns {StaleProduct[]} */
function staleProductsOf(statusDetail) {
  return PRODUCTS.filter(product => statusDetail?.[product]?.isUpdated === false)
    .map(product => ({ product, lastUpdatedAt: _timestampOrNull(statusDetail[product].lastUpdatedAt) }));
}

/** @param {string} itemId @returns {Promise<{status:string,executionStatus:string|null,staleProducts:StaleProduct[]}|null>} */
async function fetchItemStatus(itemId) {
  const apiKey = await _ensureApiKey();
  const item = await _apiGet(apiKey, `/items/${encodeURIComponent(itemId)}`);
  if (!item) return null;
  return {
    status: String(item.status || ''),
    executionStatus: item.executionStatus ?? null,
    staleProducts: staleProductsOf(item.statusDetail),
  };
}

/**
 * Autorização da aplicação, lida no item-espelho. As listas por item devolvem o
 * `itemId` original; a leitura por recurso (`/accounts/{id}`, `/investments/{id}`)
 * devolve o do espelho. Corretora não tem conta, daí o investimento. `null` quando o
 * espelho não foi encontrado: ausência de leitura, nunca "sem vencimento".
 * @param {string} itemId @returns {Promise<ItemAuthorization|null>}
 */
async function fetchItemAuthorization(itemId) {
  const apiKey = await _ensureApiKey();
  for (const resource of ['accounts', 'investments']) {
    const list = await _apiGet(apiKey, `/${resource}?itemId=${encodeURIComponent(itemId)}`);
    const id = list?.results?.[0]?.id;
    if (!id) continue;
    const mirrorId = (await _apiGet(apiKey, `/${resource}/${encodeURIComponent(id)}`))?.itemId;
    if (!mirrorId || mirrorId === itemId) continue;
    const autorizacao = await fetchOwnAuthorization(mirrorId);
    if (autorizacao) return autorizacao;
  }
  return null;
}

/**
 * Autorização guardada no próprio item (o do MeuPluggy, quando ele já está na lista).
 * @param {string} itemId @returns {Promise<ItemAuthorization|null>}
 */
async function fetchOwnAuthorization(itemId) {
  const apiKey = await _ensureApiKey();
  const item = await _apiGet(apiKey, `/items/${encodeURIComponent(itemId)}`);
  if (!item) return null;
  return {
    expiresAt: _timestampOrNull(item.consentExpiresAt),
    expired: item.error?.code === AUTHORIZATION_EXPIRED
      || item.executionStatus === AUTHORIZATION_EXPIRED,
  };
}

/** @param {string} itemId @returns {Promise<Array<{id:string,products:string[],expiresAt:string|null,revokedAt:string|null}>>} */
async function fetchItemConsents(itemId) {
  const apiKey = await _ensureApiKey();
  const resp = await _apiGet(apiKey, `/consents?itemId=${encodeURIComponent(itemId)}`);

  // API returns paginated envelope: {total, totalPages, page, results}
  // Not a bare array. Extract results, defaulting to empty array if missing.
  const consents = (resp && Array.isArray(resp.results)) ? resp.results : [];

  return consents.map(c => ({
    id: String(c?.id || ''),
    products: Array.isArray(c?.products) ? c.products.map(String) : [],
    expiresAt: c?.expiresAt ?? null,
    revokedAt: c?.revokedAt ?? null,
  }));
}

module.exports = { fetchItemStatus, fetchItemConsents, fetchItemAuthorization, fetchOwnAuthorization, staleProductsOf };
