'use strict';
// @ts-check
// pluggy/bills.js — faturas fechadas de cartão, API oficial da Pluggy.
//
// Conferido contra a resposta da API, sem paginação visível:
// o fechamento vem em `billClosingDate` e a data de pagamento em `paymentDate`
// — os dois nomes que `normalizeBill` lia errado. Armadilhas do formato: o
// pagamento chega duplicado e fatura antiga pode vir sem pagamento.

const { _ensureApiKey, _apiGet } = require('./api.js');

/** @param {string} accountId @returns {Promise<any[]>} */
async function fetchAccountBills(accountId) {
  const apiKey = await _ensureApiKey();
  const resposta = await _apiGet(apiKey, `/bills?accountId=${encodeURIComponent(accountId)}`);
  return Array.isArray(resposta?.results) ? resposta.results : [];
}

module.exports = { fetchAccountBills };
