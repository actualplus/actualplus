'use strict';
// @ts-check
const { foldKeepSpaces } = require('../../lib/text.js');

// Catálogos do orçamento que as ferramentas somente leitura consultam: carregamento
// com teto, busca sem acento/caixa e as linhas públicas de id e nome. O MCP e o
// Pergunte usam esta mesma leitura.

const MAX_CATALOG = { categories: 500, payees: 300, accounts: 200, closedAccounts: 500 };

/** @param {any} deps */
async function loadCatalogs(deps) {
  const load = async (/** @type {'categories'|'payees'|'accounts'} */ name, /** @type {any[]} */ fallback) => {
    const rows = deps[name] ? await deps[name]() : fallback;
    if (!Array.isArray(rows) || rows.length > MAX_CATALOG[name]) throw new Error('catalog_unavailable');
    return rows;
  };
  return { categories: await load('categories', []), payees: await load('payees', []), accounts: await load('accounts', []) };
}

/**
 * Contas encerradas, lidas só quando pedidas: ficam fora do catálogo padrão.
 * @param {any} sources @returns {Promise<any[]>}
 */
async function loadClosedAccounts(sources) {
  const rows = sources.closedAccounts ? await sources.closedAccounts() : [];
  if (!Array.isArray(rows) || rows.length > MAX_CATALOG.closedAccounts) {
    throw new Error('catalog_unavailable');
  }
  return rows;
}

/**
 * Contas que validam `accountIds`: as abertas e, se algum ID pedido não for de uma
 * delas, também as encerradas.
 * @param {any} sources @param {any[]} open @param {unknown} ids
 */
async function accountsForIds(sources, open, ids) {
  const known = new Set(open.map(account => account.id));
  if (!Array.isArray(ids) || ids.every(id => known.has(id))) return open;
  return [...open, ...await loadClosedAccounts(sources)];
}

const fold = (/** @type {unknown} */ value) => foldKeepSpaces(value || '');

/** @param {any[]} list @param {string} [busca] */
const catalogMatches = (list, busca) => list.filter(item => !busca || fold(item.name).includes(fold(busca)));

/** @param {any[]} list @param {string|undefined} busca @param {number} limit */
const catalogRows = (list, busca, limit) => catalogMatches(list, busca).slice(0, limit).map(item => ({ id: item.id, name: item.name }));

module.exports = { MAX_CATALOG, loadCatalogs, loadClosedAccounts, accountsForIds, fold, catalogMatches, catalogRows };
