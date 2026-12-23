'use strict';
// @ts-check
const { _ensureApiKey, _apiGet } = require('./api.js');
const { installmentDetailsOf } = require('./payload.js');

// A API aceita até 500 ids por pedido, mas 500 UUIDs passam de 18 KB de URL,
// acima do limite usual de proxies e CDNs (~8 KB). 100 cabem em ~4 KB.
const IDS_PER_REQUEST = 100;

function _after(next) {
  if (typeof next !== 'string' || !next) return null;
  try { return new URLSearchParams(next.slice(next.indexOf('?') + 1)).get('after') || null; }
  catch { return null; }
}

/**
 * Busca todas as transações de uma conta. Uma resposta incompleta nunca é
 * convertida em sucesso: isso é especialmente importante para o watermark.
 * @param {string} accountId
 * @param {{dateFrom?:string,dateTo?:string,createdAtFrom?:string,ids?:string[],apiKey?:string,apiGet?:Function,maxPages?:number}} [options]
 */
async function listAccountTransactions(accountId, options = {}) {
  if (!accountId) throw new TypeError('accountId é obrigatório');
  const apiKey = options.apiKey || await _ensureApiKey();
  const get = options.apiGet || _apiGet;
  const maxPages = options.maxPages ?? 1000;
  let cursor = null;
  const seenCursors = new Set();
  const seenIds = new Set();
  const transactions = [];
  let pages = 0;
  let complete = true;
  while (true) {
    if (++pages > maxPages) { complete = false; break; }
    const query = new URLSearchParams({ accountId });
    for (const key of ['dateFrom', 'dateTo', 'createdAtFrom']) {
      if (options[key]) query.set(key, options[key]);
    }
    if (options.ids?.length) query.set('ids', options.ids.join(','));
    if (cursor) query.set('after', cursor);
    const response = await get(apiKey, `/v2/transactions?${query}`);
    if (!response || typeof response !== 'object' || !Array.isArray(response.results)) {
      complete = false; break;
    }
    for (const transaction of response.results) {
      const id = transaction && transaction.id != null ? String(transaction.id) : null;
      const key = `${accountId}:${id || JSON.stringify(transaction)}`;
      if (!seenIds.has(key)) { seenIds.add(key); transactions.push(transaction); }
    }
    if (response.next == null || response.next === '') break;
    const next = _after(response.next);
    if (!next) { complete = false; break; }
    if (next === cursor || seenCursors.has(next)) { complete = false; break; }
    seenCursors.add(next);
    cursor = next;
  }
  return { complete, transactions, pages, cursor };
}

/**
 * Parcelamento atual de transações já importadas, lido direto por id. Lote
 * incompleto lança: o chamador mantém o cache anterior em vez de apagar o que
 * não chegou. Id ausente da resposta sai do resultado (a Pluggy o removeu).
 * @param {string} accountId UUID da conta na Pluggy
 * @param {string[]} ids
 * @param {{apiKey?:string,apiGet?:Function}} [options]
 * @returns {Promise<Record<string, InstallmentDetails>>}
 */
async function fetchInstallmentDetails(accountId, ids, options = {}) {
  /** @type {Record<string, InstallmentDetails>} */
  const details = {};
  for (let start = 0; start < ids.length; start += IDS_PER_REQUEST) {
    const batch = ids.slice(start, start + IDS_PER_REQUEST);
    const { complete, transactions } = await listAccountTransactions(accountId, { ...options, ids: batch });
    if (!complete) throw new Error('resposta incompleta da Pluggy');
    const requested = new Set(batch);
    for (const transaction of transactions) {
      const id = transaction?.id != null ? String(transaction.id) : null;
      const current = id && requested.has(id) ? installmentDetailsOf(transaction) : null;
      if (current) details[id] = current;
    }
  }
  return details;
}

module.exports = { listAccountTransactions, fetchInstallmentDetails, IDS_PER_REQUEST, _after };
